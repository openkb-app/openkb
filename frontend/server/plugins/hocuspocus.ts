import { defineNitroPlugin, useRuntimeConfig } from 'nitropack/runtime'
import { Hocuspocus } from '@hocuspocus/server'
import { SQLite } from '@hocuspocus/extension-sqlite'
import type * as Y from 'yjs'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { flushPendingStores } from '../utils/hocuspocus'
import { drupalGateDeps, validateFieldValues, type RouterDeps } from '../utils/session-router'
import { closeAgentSessions } from '../utils/agent-sessions'
import { hasNewFile } from '../utils/commit-files'
import { fetchFileOwnerUids } from '../utils/files'
import { drupalRefsByLabel } from '../utils/field-refs'
import { sharedFieldSource } from '../utils/drupal-fields'
import { settleDocument, unloadMayRelease, type CollabControl, type CollabControlDeps, type SettleableDocument } from '../utils/collab-control'
import { COLLAB_UPLOAD_COMMIT_MS } from '../utils/collab-timing'
import { CollabAttribution } from '../collab/attribution'
import { Checkpoints } from '../collab/checkpoints'
import { CommentSync } from '../collab/comment-sync'
import { JoinGate } from '../collab/join-gate'
import { nodeIdOfDocument, Seeding } from '../collab/seeding'
import { restoreServerMapAfterPeerWrites, SERVER_MAPS } from '../utils/collab-meta-guard'

/**
 * Collaboration server.
 *
 * Storage model — two layers:
 *   - Hot: Y.Doc binary, persisted to SQLite by @hocuspocus/extension-sqlite.
 *     Continuous, fine-grained, crash-safe. NOT a Drupal revision.
 *   - Cold: committed markdown in Drupal. Written by the one server-side
 *     commit service (server/utils/commit.ts) — from the manual Save RPC
 *     (POST /api/node/<nid>/commit) and from the auto-checkpoint triggers
 *     below (last-peer-disconnect + quiet/max-dirty timers). Drupal is the
 *     source of truth at rest; one commit, one revision.
 *
 * Document shape: the `default` XmlFragment holds the body, the `fields` Y.Map
 * holds the node title and every field the `frontmatter` form display exposes
 * (shared/entity-fields.ts), and `_meta` below carries the coordination
 * state. Fields are seeded from Drupal on the same session-less reconcile as
 * the body.
 *
 * Coordination via Y.Doc `_meta` map (synced to every connected client,
 * written only by this server: what a peer changes in it is set back):
 *   - drupal_changed         (number)  Drupal's `changed` for the latest
 *                                      revision the live session knows about.
 *                                      Bumped on successful commit.
 *   - last_save_at           (number)  Wall clock of the last successful
 *                                      commit — the "Saved Xs ago" chip.
 *   - last_commit_hash       (string)  sha256 of the last committed markdown.
 *                                      The commit service's dirty check: equal
 *                                      hash ⇒ nothing to write. Seeded on load
 *                                      from Drupal's body so a freshly-hydrated
 *                                      unchanged doc is clean (zero revisions).
 *   - last_commit  ({ at, changed, hash, trigger })  Confirmed-checkpoint
 *                                      signal. Clients observe `last_commit.at`
 *                                      to clear their y-indexeddb mirror only
 *                                      after a commit Drupal accepted.
 *   - commit_error ({ at, kind, message, fields, trigger })  Last failed
 *                                      commit (e.g. 422 validation) surfaced to
 *                                      peers; `fields` maps JSON:API field
 *                                      names to messages for the Frontmatter-
 *                                      Form's per-field error slots. Cleared
 *                                      on the next successful commit.
 *   - fields_baseline        (object)  Drupal's values for the exposed fields
 *                                      at seed time, keyed by frontmatter key.
 *                                      The commit's field diff measures the
 *                                      session's edits from it.
 *   - external_change_detected ({ actual, at, fields })  Set when Drupal refuses
 *                                      a commit as stale (409) — an agent or
 *                                      another tab PATCHed via JSON:API while
 *                                      the session was live. `fields`, when
 *                                      present, names the frontmatter keys that
 *                                      moved away from `fields_baseline`.
 *                                      Clients observe and show the
 *                                      external-change banner. Cleared once
 *                                      `drupal_changed` catches up.
 *   - reset_at               (number)  Stamp written when a session-less
 *                                      reconcile (seedFromDrupal) rewrote the
 *                                      prosemirror fragment from Drupal.
 *
 * Auto-checkpoints: CheckpointScheduler arms a per-doc quiet timer
 * (OKB_COLLAB_COMMIT_QUIET_MS) on every edit and a max-dirty backstop
 * (OKB_COLLAB_COMMIT_MAX_DIRTY_MS) once per dirty window; last-peer-disconnect
 * fires an immediate checkpoint. All route through commitDocument, which is
 * idempotent (the hash dirty-check makes an unchanged doc a no-op).
 *
 * Server-initiated credentials: a checkpoint, a seed and a conversation
 * statement all go out under this server's own OAuth client (ADR 0001,
 * server/utils/collab-identity.ts) — never a captured peer cookie. The session
 * cookie captured in onAuthenticate is still re-verified before a checkpoint
 * (sessionStillValid): a session whose access has died must not have its
 * keystrokes made durable.
 *
 * Who wrote what is stated on this server's connection and no other, so every
 * checkpoint goes out on it, whoever triggered it, and names that caller as the
 * account acting.
 *
 * Auth: parses the `node:<nid>` document namespace, reads the Drupal session
 * cookie from the WS handshake, and calls Drupal's join gate
 * (`GET /openkb/node/<nid>/join-access`), which answers node update access,
 * the session fields this account may not edit, and who the account is.
 *
 * Hosting constraints (embedded-in-Nitro mode):
 *   - The SQLite snapshot (HOCUSPOCUS_SQLITE, default `var/hocuspocus.sqlite`)
 *     is the only crash-safe copy of uncommitted edits. In hosted envs its
 *     directory MUST be a persistent volume; a lost snapshot silently drops
 *     everything since the last manual Save-to-history. When we go
 *     multi-env, the designated replacement is `@hocuspocus/extension-database`
 *     reusing the project DB — SQLite stays fine single-replica.
 *     `extension-sqlite` brings `better-sqlite3` as a regular dependency.
 *   - Exactly ONE replica of this server may run. Y.Doc state is held
 *     in-process; a second replica split-brains every document. See the
 *     deploy notes in the repo README ("Hosting the collab server").
 *   - Embedded mode (we construct `Hocuspocus`, not the built-in `Server`)
 *     never fires the `onRequest` / `onUpgrade` / `onListen` hooks — the
 *     HTTP/WS upgrade lives in Nitro (`routes/collaboration.ts`). Check
 *     this before adopting any new hocuspocus extension: an extension that
 *     relies on those hooks will silently do nothing here.
 */

/**
 * The key the attribution snapshot is signed with.
 *
 * The snapshot syncs to clients like any Y type, so adoption trusts only what
 * this server provably wrote. Drupal never sees a signature, so the server's
 * own client secret is the key. Without one, nothing is signed or adopted.
 */
const SNAPSHOT_KEY = process.env.OKB_COLLAB_CLIENT_SECRET ?? ''

/** The SQLite snapshot store's path: HOCUSPOCUS_SQLITE, else var/hocuspocus.sqlite. */
function resolveSqlitePath(): string {
  const raw = process.env.HOCUSPOCUS_SQLITE
  if (raw && raw.length > 0) {
    return isAbsolute(raw) ? raw : resolve(process.cwd(), raw)
  }
  return resolve(process.cwd(), 'var/hocuspocus.sqlite')
}

export default defineNitroPlugin((nitroApp) => {
  const config = useRuntimeConfig()
  const DRUPAL_URL = (config.drupalBaseUrl as string).replace(/\/$/, '')
  const SQLITE_PATH = resolveSqlitePath()

  mkdirSync(dirname(SQLITE_PATH), { recursive: true })

  // How many sessions have authenticated for a document, and the count as it
  // stood when an unload began: teardown awaits, the next session can arrive
  // meanwhile, and nothing else tells the two apart.
  const claims = new Map<string, number>()
  const unloadingAt = new Map<string, number>()

  const fieldSource = sharedFieldSource(DRUPAL_URL)

  // The parts are created right after `hp`; its hooks run only at event time.
  const hp: Hocuspocus = new Hocuspocus({
    extensions: [new SQLite({ database: SQLITE_PATH })],

    async onAuthenticate({ documentName, token, requestHeaders }) {
      const user = await gate.admit({ documentName, token, requestHeaders })
      // This session's claim, so a previous one's teardown can tell the state
      // it releases from the state this just established.
      claims.set(documentName, (claims.get(documentName) ?? 0) + 1)
      attribution.addPeer(documentName, user)
      // A warm document nobody is connected to: reconcile before this
      // connection syncs.
      await seeding.seedIdleDocument(documentName)
      return { user: user ?? { name: 'editor', uid: 0 } }
    },

    async onLoadDocument({ documentName, document }) {
      // Before any peer syncs: these maps are this server's alone.
      for (const mapName of SERVER_MAPS) {
        restoreServerMapAfterPeerWrites(document as unknown as Y.Doc, mapName)
      }
      const seedOutcome = await seeding.seedOnLoad(documentName, document)
      const nid = nodeIdOfDocument(documentName)
      if (!Number.isFinite(nid)) return
      // Free: resolves from the read the seed pass just made.
      attribution.attach(documentName, document, await seeding.fetchDrupalBody(nid), seedOutcome)
    },

    // A peer signing a block off: recorded under their connection, delivered
    // by the checkpoint this triggers. Drupal answers in `_meta.review`.
    async onStateless({ documentName, connection, payload }) {
      if (!/^node:\d+$/.test(documentName) || checkpoints.isRetired(documentName)) return
      const uid = (connection.context as { user?: { uid?: number } })?.user?.uid ?? 0
      if (!attribution.recordSignOffs(documentName, uid, payload)) return
      await checkpoints.scheduler.checkpoint(documentName, 'manual', { uid })
    },

    // Every doc mutation re-arms the quiet timer (and arms the max-dirty
    // backstop once per window). Meta-only writes from a commit also land here
    // and harmlessly re-arm; the next quiet fire is a clean no-op.
    async onChange({ documentName, document }) {
      if (!/^node:\d+$/.test(documentName) || checkpoints.isRetired(documentName)) return
      if (hasNewFile(document as unknown as Y.Doc)) checkpoints.scheduler.onUpload(documentName, COLLAB_UPLOAD_COMMIT_MS)
      else checkpoints.scheduler.onActivity(documentName)
    },

    async onDisconnect({ documentName, document, socketId, clientsCount }) {
      // A tab closed or reloaded mid-turn: its takes end now, not when they lapse.
      attribution.releaseSocketTakes(document, socketId)
      if (/^node:\d+$/.test(documentName) && !checkpoints.isRetired(documentName)) {
        // Last peer leaving triggers an immediate checkpoint (idempotent).
        checkpoints.scheduler.onDisconnect(documentName, clientsCount)
      }
    },

    /**
     * Holds the unload until the checkpoint still reading the document is
     * done: the last peer's checkpoint runs unawaited, and hocuspocus's own
     * guard counts only connections and pending stores. A peer arriving
     * meanwhile cancels the unload.
     */
    async beforeUnloadDocument({ documentName }) {
      unloadingAt.set(documentName, claims.get(documentName) ?? 0)
      await checkpoints.scheduler.waitIdle(documentName)
    },

    /**
     * Releases everything held for one document — the captured session cookie
     * above all, a live credential with no business outliving its editing.
     */
    async afterUnloadDocument({ documentName }) {
      const unloadedAt = unloadingAt.get(documentName)
      unloadingAt.delete(documentName)
      await checkpoints.scheduler.waitIdle(documentName)
      // The next session may have arrived during the wait and set this state
      // up again; it must keep it.
      if (!unloadMayRelease(unloadedAt, claims.get(documentName) ?? 0)) return
      checkpoints.scheduler.stop(documentName)
      gate.release(documentName)
      attribution.release(documentName)
      seeding.release(documentName)
      claims.delete(documentName)
      comments.release(documentName)
    },
  })

  const gate = new JoinGate(DRUPAL_URL, documentName => hp.closeConnections(documentName))
  const attribution = new CollabAttribution(hp, SNAPSHOT_KEY)
  const comments = new CommentSync(hp)
  const seeding: Seeding = new Seeding({
    hp,
    fieldSource,
    waitIdle: documentName => checkpoints.scheduler.waitIdle(documentName),
    rebaseAfterReseed: (documentName, outcome) => attribution.rebaseAfterReseed(documentName, outcome),
  })
  const checkpoints = new Checkpoints({ hp, fieldSource, seeding, attribution, comments, gate })

  console.log(`[collab] plugin init, sqlite at ${SQLITE_PATH}`)

  ;(nitroApp as unknown as { hocuspocus: Hocuspocus }).hocuspocus = hp

  // The one checkpoint entry point (see useCheckpoint): the manual Save RPC,
  // publish, revert and a peer's sign-off all get the whole checkpoint.
  ;(nitroApp as unknown as { okbCheckpoint: Checkpoints['checkpoint'] }).okbCheckpoint
    = (documentName, trigger, identity) => checkpoints.checkpoint(documentName, trigger, identity)

  // Agent write path (OKB-61): what a human session gets from this plugin,
  // handed over so server/utils/session-router.ts stays testable on stubs.
  ;(nitroApp as unknown as { okbAgentRouter: RouterDeps }).okbAgentRouter = {
    ...drupalGateDeps(),
    host: hp,
    fetchSpecs: fieldSource.fetchSpecs,
    validateValues: validateFieldValues,
    fetchBody: nid => seeding.fetchDrupalBody(nid),
    checkpoint: (documentName, trigger, identity) => checkpoints.checkpoint(documentName, trigger, identity),
    fetchFileOwners: fetchFileOwnerUids,
    refsByLabel: drupalRefsByLabel,
  }

  // Settle path (OKB-97): the delete route stands this server down for one
  // document before it DELETEs the node; the ordering lives in
  // server/utils/collab-control.ts.
  const controlDeps: CollabControlDeps = {
    documents: hp.documents as unknown as Map<string, SettleableDocument>,
    retire: documentName => checkpoints.retire(documentName),
    disarm: documentName => checkpoints.scheduler.disarm(documentName),
    waitIdle: documentName => checkpoints.scheduler.waitIdle(documentName),
    closeConnections: documentName => hp.closeConnections(documentName),
    unload: document => hp.unloadDocument(document as unknown as Parameters<typeof hp.unloadDocument>[0]),
  }
  ;(nitroApp as unknown as { okbCollabControl: CollabControl }).okbCollabControl = {
    settle: async (documentName) => {
      // Agents leave without persisting: a settle exists so nothing writes to
      // the node, and a held session would block the unload.
      await closeAgentSessions({ document: documentName, persist: false })
      const report = await settleDocument(controlDeps, documentName)
      // Only now: waitIdle needs the scheduler state that stop() drops.
      checkpoints.scheduler.stop(documentName)
      console.log(
        `[collab] settled ${documentName} for delete `
        + `(live: ${report.live}, connections closed: ${report.connections})`,
      )
      return report
    },
  }

  // Shutdown flush (idempotent): pending debounced stores reach SQLite before
  // the process dies.
  // - nitro `close` hook: programmatic close, dev-worker replacement, and
  //   SIGTERM/SIGINT via nitro's graceful shutdown in production.
  // - process signal handlers: node entries without that. `nuxt dev` runs nitro
  //   in a worker that gets no signals; frontend/scripts/dev-server.sh calls
  //   POST /api/collab/flush instead.
  // A handler re-raises its signal when no other listener remains.
  let shutdownDone: Promise<void> | null = null

  /** Stops the timers and flushes every document store, once. */
  function shutdown(reason: string): Promise<void> {
    if (!shutdownDone) {
      console.log(`[collab] shutdown (${reason}): flushing document stores`)
      checkpoints.scheduler.stopAll()
      // The last sliver's accounting persists with its text (ADR 0005).
      attribution.stopAll()
      // Agents leave without a checkpoint: the flush puts what they wrote in
      // the snapshot.
      shutdownDone = closeAgentSessions({ persist: false })
        .then(() => flushPendingStores(hp))
        .then(count => console.log(`[collab] shutdown complete, ${count} document(s) flushed`))
        .catch(err => console.error('[collab] shutdown failed:', (err as Error).message))
    }
    return shutdownDone
  }

  nitroApp.hooks.hook('close', () => shutdown('nitro close'))

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      shutdown(signal).finally(() => {
        if (process.listenerCount(signal) === 0) {
          process.kill(process.pid, signal)
        }
      })
    })
  }
})
