import type * as Y from 'yjs'
import type { Hocuspocus } from '@hocuspocus/server'
import { ceFileLists } from '../utils/commit-files'
import { seedFromDrupal, type SeedDeps, type SeedOutcome } from '../utils/doc-seed'
import type { FieldSource } from '../utils/drupal-fields'
import { fetchCeWorkingCopy, fetchInlineComments, type CePageRead } from '../utils/drupal'
import { asCollabServer, collabIdentityConfigured } from '../utils/collab-identity'
import type { StoredConversations } from '../utils/collab-comments'
import { mapCeFieldValues, type FieldValues } from '../utils/entity-fields'
import { COLLAB_DRUPAL_TIMEOUT_MS } from '../utils/collab-timing'
import type { PageFileLists } from '#shared/utils/page-files'

/**
 * How long one read of the working copy answers for the whole seed pass.
 *
 * The lanes of a pass (`changed`, body, fields, block-meta sidecar, uuid) must
 * describe one revision. Long enough to span a pass, short enough that every
 * checkpoint still reads Drupal fresh.
 */
const WORKING_COPY_MEMO_MS = 1_000

/** The node id a `node:<nid>` document name carries, or NaN. */
export function nodeIdOfDocument(documentName: string): number {
  return Number(/^node:(\d+)$/.exec(documentName)?.[1])
}

/** What seeding needs from the rest of the collab server. */
export interface SeedingOptions {
  hp: Hocuspocus
  fieldSource: FieldSource
  /** Resolves once no checkpoint runs for the document. */
  waitIdle: (documentName: string) => Promise<void>
  /** Re-takes the attribution baseline after a reseed rewrote the body. */
  rebaseAfterReseed: (documentName: string, outcome: SeedOutcome) => void
}

/**
 * Reconciles documents with Drupal's working copy (server/utils/doc-seed.ts):
 * on load, and for a warm document nobody is connected to.
 */
export class Seeding {
  /**
   * One read of a node's working copy, shared by every lane of the seed pass
   * that follows it. Holds the in-flight promise, so concurrent lanes share
   * the request.
   */
  private readonly workingCopyMemo = new Map<number, { read: Promise<CePageRead | null>, expiresAt: number }>()

  /** In-flight idle reseeds, so two editors arriving together reconcile once. */
  private readonly idleSeeds = new Map<string, Promise<void>>()

  /** The lanes of a seed pass, all off one working-copy read. */
  readonly seedDeps: SeedDeps = {
    fetchChanged: nid => this.fetchDrupalChanged(nid),
    fetchBody: nid => this.fetchDrupalBody(nid),
    fetchFields: nid => this.fetchWorkingCopyFields(nid),
    fetchFiles: nid => this.fetchWorkingCopyFiles(nid),
    fetchBlockMeta: nid => this.fetchDrupalBlockMeta(nid),
    fetchComments: nid => this.fetchStoredComments(nid),
  }

  constructor(private readonly options: SeedingOptions) {}

  /**
   * The revision the seed lanes compare against: the **working copy**, read
   * as this server (ADR 0001).
   *
   * - It is the revision the commit service writes and compares. The
   *   published default would make a moderated page with a forward draft look
   *   permanently divergent (OKB-64).
   * - Every lane resolves from this one memoized read: `field_kb_block_meta`
   *   is keyed by the block ids of its own revision's body.
   * - Null without an identity: anonymous cannot see a working copy.
   */
  async fetchWorkingCopy(nid: number): Promise<CePageRead | null> {
    // A null lane reads as "nothing to change", so the skip is logged.
    if (!collabIdentityConfigured()) {
      console.warn(`[collab] node:${nid}: working copy not read — this server has no OAuth client configured`)
      return null
    }
    const hit = this.workingCopyMemo.get(nid)
    if (hit && hit.expiresAt > Date.now()) return hit.read
    const pending = (async () => {
      try {
        return await asCollabServer(auth => fetchCeWorkingCopy(auth, nid, undefined, COLLAB_DRUPAL_TIMEOUT_MS))
      }
      catch (err) {
        console.error('[collab] working-copy fetch failed:', (err as Error).message)
        return null
      }
    })()
    this.workingCopyMemo.set(nid, { read: pending, expiresAt: Date.now() + WORKING_COPY_MEMO_MS })
    return pending
  }

  /** Drops the memoized read, so the next lane reads Drupal again. */
  forgetWorkingCopy(nid: number): void {
    if (Number.isFinite(nid)) this.workingCopyMemo.delete(nid)
  }

  /** Drupal's `changed` of the working copy. */
  async fetchDrupalChanged(nid: number): Promise<number | null> {
    return (await this.fetchWorkingCopy(nid))?.page.changed ?? null
  }

  /** The working copy's body. */
  async fetchDrupalBody(nid: number): Promise<string | null> {
    return (await this.fetchWorkingCopy(nid))?.page.body ?? null
  }

  /** The working copy's block-meta sidecar. */
  async fetchDrupalBlockMeta(nid: number): Promise<string | null> {
    return (await this.fetchWorkingCopy(nid))?.page.blockMeta ?? null
  }

  /**
   * The field values, mapped off the working-copy read. Only the specs come
   * from elsewhere (`GET /openkb/schema`, cached).
   */
  async fetchWorkingCopyFields(nid: number): Promise<FieldValues | null> {
    const [read, specs] = await Promise.all([this.fetchWorkingCopy(nid), this.options.fieldSource.fetchSpecs()])
    return read && specs !== null ? mapCeFieldValues(specs, read.props) : null
  }

  /** The page file lists, off the same working-copy read. */
  async fetchWorkingCopyFiles(nid: number): Promise<PageFileLists | null> {
    const read = await this.fetchWorkingCopy(nid)
    return read ? ceFileLists(read.props) : null
  }

  /**
   * The page's stored conversations, read as this server.
   *
   * Conversations are entities beside the page, so they need a request of
   * their own; the uuid off the working copy tells this page from an earlier
   * one with the same node id. Null is "could not ask", and the reconcile then
   * leaves the document's conversations alone.
   */
  async fetchStoredComments(nid: number): Promise<StoredConversations | null> {
    if (!collabIdentityConfigured()) return null
    const [read, stored] = await Promise.all([
      this.fetchWorkingCopy(nid),
      asCollabServer(auth => fetchInlineComments(auth, 'node', nid, AbortSignal.timeout(COLLAB_DRUPAL_TIMEOUT_MS)))
        .catch((err) => {
          console.error(`[collab] node:${nid}: conversations not read:`, (err as Error).message)
          return null
        }),
    ])
    return read && stored ? { uuid: read.page.id, messages: stored.messages } : null
  }

  /** Reconciles a document hocuspocus is loading. */
  seedOnLoad(documentName: string, document: Y.Doc): Promise<SeedOutcome> {
    return seedFromDrupal(documentName, document, this.seedDeps)
  }

  /**
   * Reconciles a document still in memory with no connections, from
   * `onAuthenticate`.
   *
   * - Unload lost a race (a store flush, a checkpoint's `_meta` writes, the
   *   next editor), so `onLoadDocument` does not fire.
   * - Runs before the connection syncs: a reset after it would empty an editor
   *   that already hydrated from the stale state.
   */
  seedIdleDocument(documentName: string): Promise<void> {
    const running = this.idleSeeds.get(documentName)
    if (running) return running

    const run = (async () => {
      const document = this.options.hp.documents.get(documentName)
      if (!document || document.isLoading || document.getConnectionsCount() > 0) return
      // Never race a checkpoint that is about to advance `drupal_changed`.
      await this.options.waitIdle(documentName)
      if (document.getConnectionsCount() > 0) return
      // Drupal may have moved while nobody was connected; the memo the last
      // checkpoint left must not answer for it.
      this.forgetWorkingCopy(nodeIdOfDocument(documentName))
      const outcome = await seedFromDrupal(documentName, document as unknown as Y.Doc, this.seedDeps, 'idle')
      this.options.rebaseAfterReseed(documentName, outcome)
    })().finally(() => { this.idleSeeds.delete(documentName) })

    this.idleSeeds.set(documentName, run)
    return run
  }

  /** Releases what seeding held for an unloaded document. */
  release(documentName: string): void {
    this.idleSeeds.delete(documentName)
    this.forgetWorkingCopy(nodeIdOfDocument(documentName))
  }
}
