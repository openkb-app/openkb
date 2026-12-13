import type * as Y from 'yjs'
import { socketOfOrigin } from './collab-attribution'

/** The maps only this server writes. */
export const SERVER_MAPS = ['_meta', '_attribution'] as const

/**
 * Keeps a map as this server wrote it: every key a socket peer changes is
 * set back right after the peer's update.
 *
 * - `_meta` holds the baselines that decide which fields are dirty and owe
 *   writers; `_attribution` holds the signed ledger snapshot. A peer must not
 *   move either, nor replay an older snapshot.
 * - A peer may still relay entries of an earlier instance of the document;
 *   setting the keys back keeps what this instance holds.
 * - Values are plain JSON, so the old value can be set again as is.
 */
export function restoreServerMapAfterPeerWrites(document: Y.Doc, mapName: string): void {
  const map = document.getMap<unknown>(mapName)
  map.observe((event, transaction) => {
    if (socketOfOrigin(transaction.origin) === null) {
      return
    }
    const changes = [...event.changes.keys]
    document.transact(() => {
      for (const [key, change] of changes) {
        if (change.action === 'add') {
          map.delete(key)
        }
        else {
          map.set(key, change.oldValue)
        }
      }
    })
  })
}
