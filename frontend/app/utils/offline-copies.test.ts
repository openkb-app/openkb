import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import {
  REQUEST_TIMEOUT_MS,
  UNSYNCED_SINCE_KEY,
  deleteOfflineCopies,
  isMirrorOf,
  mirrorKey,
  offlineCopiesOf,
  rememberOfflineCopy,
} from './offline-copies'

/** Stores a mirror as the editor does, flagged unsynced when `since` is given. */
async function storeMirror(name: string, since?: number): Promise<void> {
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence(name, doc)
  await persistence.whenSynced
  doc.getText('body').insert(0, 'x')
  if (since) {
    await persistence.set(UNSYNCED_SINCE_KEY, since)
  }
  await persistence.destroy()
  doc.destroy()
}

/** A localStorage that keeps its items in memory. */
function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const items = new Map<string, string>()
  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  }
}

/** Removes `indexedDB.databases()`, as in browsers that do not have it. */
function removeDatabaseListing(): void {
  Object.defineProperty(indexedDB, 'databases', { value: undefined, configurable: true })
}

/** Brings `indexedDB.databases()` back. */
function restoreDatabaseListing(): void {
  delete (indexedDB as { databases?: unknown }).databases
  vi.restoreAllMocks()
}

/** Every database name in this browser. */
async function databaseNames(): Promise<string[]> {
  const databases = await indexedDB.databases()
  return databases.map(database => database.name ?? '').sort()
}

describe('offline copies', () => {
  beforeEach(async () => {
    for (const name of await databaseNames()) {
      indexedDB.deleteDatabase(name)
    }
  })

  afterEach(() => {
    restoreDatabaseListing()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('matches only mirrors of the given account', () => {
    expect(isMirrorOf(mirrorKey(5, 1)!, 1)).toBe(true)
    expect(isMirrorOf(mirrorKey(5, 11)!, 1)).toBe(false)
    expect(isMirrorOf(mirrorKey(1, 5)!, 1)).toBe(false)
    expect(isMirrorOf('other-db-1', 1)).toBe(false)
  })

  it('lists and deletes the copies of one account, others stay', async () => {
    await storeMirror(mirrorKey(1, 7)!)
    await storeMirror(mirrorKey(2, 7)!, Date.now())
    await storeMirror(mirrorKey(1, 8)!, Date.now())
    await storeMirror('unrelated')

    const copies = await offlineCopiesOf(7)
    expect(copies.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'openkb-node-1-7', unsynced: false },
      { name: 'openkb-node-2-7', unsynced: true },
    ])

    await deleteOfflineCopies(copies)
    expect(await databaseNames()).toEqual(['openkb-node-1-8', 'unrelated'])
  })

  it('deletes a copy whose mirror is still open', async () => {
    const doc = new Y.Doc()
    const persistence = new IndexeddbPersistence(mirrorKey(3, 7)!, doc)
    await persistence.whenSynced

    await deleteOfflineCopies(await offlineCopiesOf(7))

    expect(await databaseNames()).toEqual([])
    doc.destroy()
  })

  it.each([
    ['is missing', removeDatabaseListing],
    ['fails', () => vi.spyOn(indexedDB, 'databases').mockRejectedValue(new Error('not allowed'))],
  ])('finds the remembered copies where the listing %s', async (_case, breakListing) => {
    vi.stubGlobal('localStorage', memoryStorage())
    await storeMirror(mirrorKey(1, 7)!, Date.now())
    await storeMirror(mirrorKey(1, 8)!)
    rememberOfflineCopy(mirrorKey(1, 7)!)
    rememberOfflineCopy(mirrorKey(1, 8)!)
    breakListing()

    const copies = await offlineCopiesOf(7)
    expect(copies).toEqual([{ name: 'openkb-node-1-7', unsynced: true }])

    await deleteOfflineCopies(copies)
    restoreDatabaseListing()
    expect(await databaseNames()).toEqual(['openkb-node-1-8'])
  })

  it('finds the copies opened in this tab where neither the listing nor localStorage is there', async () => {
    vi.stubGlobal('localStorage', undefined)
    await storeMirror(mirrorKey(4, 7)!)
    rememberOfflineCopy(mirrorKey(4, 7)!)
    removeDatabaseListing()

    const copies = await offlineCopiesOf(7)
    expect(copies.map(copy => copy.name)).toContain('openkb-node-4-7')

    await deleteOfflineCopies(copies)
    restoreDatabaseListing()
    expect(await databaseNames()).not.toContain('openkb-node-4-7')
  })

  it('counts a copy that cannot be opened as unsynced, and still deletes it', async () => {
    await storeMirror(mirrorKey(5, 7)!)
    await storeMirror(mirrorKey(6, 7)!)
    const open = indexedDB.open.bind(indexedDB)
    vi.spyOn(indexedDB, 'open').mockImplementation((name, version) => {
      if (name === mirrorKey(5, 7)) {
        throw new Error('broken')
      }
      return open(name, version)
    })

    const copies = await offlineCopiesOf(7)
    expect(copies.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'openkb-node-5-7', unsynced: true },
      { name: 'openkb-node-6-7', unsynced: false },
    ])

    await deleteOfflineCopies(copies)
    expect(await databaseNames()).toEqual([])
  })

  it('stops waiting for a delete that a connection blocks', async () => {
    await storeMirror(mirrorKey(7, 7)!)
    // A connection without a versionchange handler never closes for the delete.
    const blocking = await new Promise<IDBDatabase>((resolve) => {
      const req = indexedDB.open(mirrorKey(7, 7)!)
      req.onsuccess = () => resolve(req.result)
    })
    const copies = await offlineCopiesOf(7)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    let settled = false
    const deleting = deleteOfflineCopies(copies).then(() => {
      settled = true
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(settled).toBe(false)

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    await deleting
    expect(settled).toBe(true)
    blocking.close()
  })
})
