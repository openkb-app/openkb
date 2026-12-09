import type * as Y from 'yjs'
import type { Hocuspocus } from '@hocuspocus/server'
import { putInlineComments } from '../utils/drupal'
import { asCollabServer, collabIdentityConfigured } from '../utils/collab-identity'
import { commentRecords, commentsSynced } from '../utils/collab-comments'
import { nodeIdOfDocument } from './seeding'

/**
 * States each document's conversations to Drupal, at every checkpoint.
 *
 * - A request of its own beside the commit: a note must not make a forward
 *   draft on a published page (ADR 0006).
 * - Every checkpoint, text or not: a review pass that types nothing still
 *   delivers what was said.
 * - Under this server's own credential, so it lands after the peers left.
 */
export class CommentSync {
  /**
   * The conversation each document last stated. Only this server writes
   * them, so an unchanged set is one Drupal already holds. In memory: a
   * restart states once more, which is a no-op.
   */
  private readonly statedComments = new Map<string, string>()

  constructor(private readonly hp: Hocuspocus) {}

  /**
   * States the document's whole conversation to Drupal.
   *
   * A full set: Drupal ends the request holding exactly what the map holds.
   * So a map never aligned with Drupal is not stated; it would delete what it
   * never read.
   */
  async sync(documentName: string): Promise<void> {
    if (!collabIdentityConfigured()) return
    const nid = nodeIdOfDocument(documentName)
    const document = this.hp.documents.get(documentName)
    if (!Number.isFinite(nid)) return
    if (!document) {
      console.error(`[collab] ${documentName}: conversations not stated — the document is gone`)
      return
    }

    const doc = document as unknown as Y.Doc
    if (!commentsSynced(doc)) {
      console.warn(`[collab] ${documentName}: conversations not stated — the document was never seeded from Drupal`)
      return
    }
    try {
      const records = commentRecords(doc)
      const stated = JSON.stringify(records)
      if (this.statedComments.get(documentName) === stated) return
      await asCollabServer(auth => putInlineComments(auth, 'node', nid, records))
      this.statedComments.set(documentName, stated)
    }
    catch (err) {
      console.error(`[collab] ${documentName}: conversations not stated:`, (err as Error).message)
    }
  }

  /** Forgets what an unloaded document stated. */
  release(documentName: string): void {
    this.statedComments.delete(documentName)
  }
}
