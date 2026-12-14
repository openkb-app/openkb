import type * as Y from 'yjs'
import type { Hocuspocus } from '@hocuspocus/server'
import { commitDocument, mergeCommitHooks, type CommitIdentity, type CommitResult, type CommitTrigger } from '../utils/commit'
import { dirtyFieldKeys, fieldsCommitHooks } from '../utils/commit-fields'
import { dirtyFileKeys, filesCommitHooks } from '../utils/commit-files'
import { blockIdCommitHooks } from '../utils/commit-block-ids'
import { seedBlockMeta } from '../utils/doc-seed'
import type { FieldSource } from '../utils/drupal-fields'
import { collabAuthHeaders, forgetCollabToken } from '../utils/collab-identity'
import { blockPrints, collabWritePayload, dischargeFieldWriters, dischargeWindow, sessionWindow, sharedIdKeepers } from '../utils/collab-attribution'
import { CheckpointScheduler } from '../utils/commit-scheduler'
import { COLLAB_COMMIT_MAX_DIRTY_MS, COLLAB_COMMIT_QUIET_MS } from '../utils/collab-timing'
import { pruneComments } from '#shared/block-comments'
import { proseDocOf, type CollabAttribution } from './attribution'
import type { CommentSync } from './comment-sync'
import type { JoinGate } from './join-gate'
import { nodeIdOfDocument, type Seeding } from './seeding'

/** The parts of the collab server a checkpoint reads and writes. */
export interface CheckpointsOptions {
  hp: Hocuspocus
  fieldSource: FieldSource
  seeding: Seeding
  attribution: CollabAttribution
  comments: CommentSync
  gate: JoinGate
}

/**
 * The auto-checkpoints and the one checkpoint entry point.
 *
 * CheckpointScheduler arms a quiet timer on every edit and a max-dirty
 * backstop once per dirty window; the last peer leaving checkpoints at once.
 * Every checkpoint is a collab write under this server's own token, stating
 * the window and who acts (ADR 0001).
 */
export class Checkpoints {
  readonly scheduler: CheckpointScheduler

  /**
   * Documents whose node is being deleted: nothing may schedule a checkpoint
   * for them (server/utils/collab-control.ts). Ids are never reissued
   * (ADR 0008), so an entry stands until the process ends.
   */
  private readonly retired = new Set<string>()

  constructor(private readonly options: CheckpointsOptions) {
    this.scheduler = new CheckpointScheduler({
      quietMs: COLLAB_COMMIT_QUIET_MS,
      maxDirtyMs: COLLAB_COMMIT_MAX_DIRTY_MS,
      commit: (documentName, trigger, identity) => this.commit(documentName, trigger, identity),
    })
  }

  /** Whether this document is stood down for a delete. */
  isRetired(documentName: string): boolean {
    return this.retired.has(documentName)
  }

  /** Stands a document down for a delete. */
  retire(documentName: string): void {
    this.retired.add(documentName)
  }

  /**
   * Checkpoints one document for a caller: the text, the window that accounts
   * for it and the caller go to Drupal in one write, as the caller.
   *
   * A retired document answers `no-document` rather than racing a PATCH
   * against the DELETE.
   */
  checkpoint(documentName: string, trigger: CommitTrigger, identity: CommitIdentity): Promise<CommitResult> {
    if (this.isRetired(documentName)) {
      return Promise.resolve({ outcome: 'no-document', committed: false } as CommitResult)
    }
    return this.scheduler.checkpoint(documentName, trigger, identity)
  }

  /**
   * This server's own identity as a commit carrier, or none without an OAuth
   * client; a checkpoint then reports `no-credentials`.
   */
  private async collabCommitIdentity(): Promise<CommitIdentity | undefined> {
    const bearer = (await collabAuthHeaders()).Authorization?.replace(/^Bearer /, '')
    return bearer ? { token: bearer } : undefined
  }

  /**
   * The frontmatter and page file fields that differ from what Drupal holds.
   * Each is reviewed like a block, so the window has to name its writers.
   */
  private dirtyFields(documentName: string): string[] {
    const held = this.options.hp.documents.get(documentName)
    if (held === undefined) return []
    const doc = held as unknown as Y.Doc
    return [...dirtyFieldKeys(doc), ...dirtyFileKeys(doc)]
  }

  /**
   * Takes Drupal's sidecar back into the live session, so the chips show
   * what the gate enforces. Null leaves the session's sidecar as it is.
   */
  private takeSidecar(documentName: string, stored: string | null): void {
    const document = this.options.hp.documents.get(documentName)
    if (!document) return
    if (stored !== null) seedBlockMeta(document as unknown as Y.Doc, stored)
    // Comments live only in this document, so this drops the ones on blocks
    // the page no longer holds. A document with no addressable blocks was
    // caught before a peer hydrated it, and is not pruned.
    const present = new Set(blockPrints(proseDocOf(document as unknown as Y.Doc)).keys())
    if (present.size > 0) pruneComments(document as unknown as Y.Doc, present)
  }

  /** Takes the sidecar a checkpoint's write answered with; re-reads when the answer lacked it. */
  private async onCheckpointWritten(documentName: string, result: CommitResult): Promise<void> {
    // The seed memo predates this write.
    this.options.seeding.forgetWorkingCopy(nodeIdOfDocument(documentName))
    if (result.blockMeta !== undefined) this.takeSidecar(documentName, result.blockMeta)
    else await this.syncSidecarFromDrupal(documentName)
  }

  /**
   * Re-reads Drupal's sidecar into a session whose checkpoint wrote nothing:
   * a moderation action moves the flags with no checkpoint behind it.
   */
  private async syncSidecarFromDrupal(documentName: string): Promise<void> {
    const nid = nodeIdOfDocument(documentName)
    if (!Number.isFinite(nid)) return
    this.takeSidecar(documentName, await this.options.seeding.fetchDrupalBlockMeta(nid))
  }

  /** One checkpoint: the attribution pass, the commit carrying it, then the sidecar and the conversations. */
  private async commit(documentName: string, trigger: CommitTrigger, identity?: CommitIdentity): Promise<CommitResult> {
    const { hp, fieldSource, attribution, comments, gate } = this.options
    // Before the window: a write landing during this await is then in it.
    const commitIdentity = await this.collabCommitIdentity()
    // The ledger has to be complete before the window is read off it.
    attribution.accountFor(documentName)
    attribution.settleSharedIds(documentName)
    const ledger = attribution.ledgerFor(documentName)
    // Taken now: commitDocument serializes the body before its first await,
    // and this is the accounting for exactly that body.
    const dirtyFieldsAtWindow = this.dirtyFields(documentName)
    const window = sessionWindow(ledger, dirtyFieldsAtWindow)
    const owed = Object.keys(window.blocks).length > 0
    // The trigger's caller acts; else the human the window elected. The
    // captured peer cookie is never replayed onto a write.
    const payload = collabWritePayload(window, identity?.uid ?? null)
    const result = await commitDocument(hp, documentName, {
      trigger,
      // A caller's access was checked on its own request, an agent's when it
      // entered the session; only the captured session needs re-verifying.
      precondition: identity ? undefined : () => gate.sessionStillValid(documentName),
      identity: commitIdentity,
      collabWrite: payload,
      hooks: mergeCommitHooks(
        fieldsCommitHooks(fieldSource.fetchSpecs),
        filesCommitHooks(),
        // Two reasons to write that the body hash cannot see:
        //  - a window Drupal has not recorded yet (the text may be there from
        //    a lost response; the credit is not);
        //  - a stated sign-off, which only a checkpoint delivers.
        {
          dirtyChecks: [
            async () => owed || payload.actions.length > 0,
          ],
        },
        // Shared ids resolve against what the blocks held before, not
        // document order, which is the client's to choose.
        blockIdCommitHooks(sharedIdKeepers(ledger.baseline)),
        // Post-commit, after a PATCH Drupal accepted: a doc write after the
        // confirmed-checkpoint signal would resurrect the y-indexeddb mirror
        // the peers just cleared.
        { postCommit: [result => this.onCheckpointWritten(documentName, result)] },
      ),
    })
    // The window is owed until Drupal holds the bytes it accounts for; a
    // failed or empty checkpoint leaves it for the next one. `adopted` is a
    // landed PATCH whose response was lost. Discharge drops only blocks still
    // equal to what the window stated.
    if (result.committed || result.adopted) {
      dischargeWindow(ledger, window)
      const held = hp.documents.get(documentName)
      if (held) {
        dischargeFieldWriters(ledger, window, dirtyFieldsAtWindow, this.dirtyFields(documentName))
        attribution.persist(documentName, held as unknown as Y.Doc, ledger)
      }
    }
    // A clean checkpoint can still find Drupal's sidecar newer (a moderation
    // action, a revert); with no confirmed-checkpoint signal it is free to re-read.
    if (result.outcome === 'clean') await this.syncSidecarFromDrupal(documentName)
    // Conversations after the body, whose sweep just dropped those on removed
    // blocks. They do not wait for a commit (ADR 0006).
    if (result.outcome !== 'no-document' && result.outcome !== 'unauthenticated') {
      await comments.sync(documentName)
    }
    // A token Drupal no longer honours: the next checkpoint issues a fresh one.
    if (result.status === 401) forgetCollabToken()
    // Nobody watches an auto-checkpoint's response, so a failure is logged.
    // `empty-body` logged itself already.
    if (!result.committed && result.outcome !== 'clean' && result.outcome !== 'empty-body') {
      console.error(
        `[collab] ${documentName}: ${trigger} checkpoint not committed (${result.outcome})`
        + (result.message ? `: ${result.message}` : '')
        + (result.fields ? ` ${JSON.stringify(result.fields)}` : ''),
      )
    }
    return result
  }
}
