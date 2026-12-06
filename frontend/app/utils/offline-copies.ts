/**
 * The offline copies (y-indexeddb mirrors) this browser stores, one database
 * per page and account.
 */

/** Mirror meta key: when the oldest edit the server has not acknowledged was made. */
export const UNSYNCED_SINCE_KEY = 'unsynced_since'

const MIRROR_KEY_PREFIX = 'openkb-node-'

/** y-indexeddb's store for meta values such as {@link UNSYNCED_SINCE_KEY}. */
const CUSTOM_STORE = 'custom'

/** localStorage key of the mirror names, for browsers that cannot list databases. */
const REMEMBERED_KEY = 'openkb-offline-copies'

/** How long one IndexedDB request may take, e.g. a delete blocked by an open connection. */
export const REQUEST_TIMEOUT_MS = 3000

/** Mirrors opened in this tab: the fallback when localStorage is not there. */
const openedInThisTab = new Set<string>()

/** One stored offline copy of an account. */
export interface OfflineCopy {
  /** IndexedDB database name. */
  name: string
  /** Whether it holds edits the server has not acknowledged, or could not be read. */
  unsynced: boolean
}

/**
 * The mirror's database name, or `null` without a uid.
 *
 * - Per page, so offline edits to page A don't clobber page B.
 * - Per user, so a shared browser profile never hands one user's unsaved
 *   edits to another. Users without a known uid would share one mirror, so
 *   they get none: a session without a uid has no copies to delete.
 */
export function mirrorKey(nid: number, uid: number | null | undefined): string | null {
  if (!uid) {
    return null
  }
  return `${MIRROR_KEY_PREFIX}${nid}-${uid}`
}

/** Whether a database name is a mirror of the account `uid`. */
export function isMirrorOf(name: string, uid: number): boolean {
  const match = /^openkb-node-\d+-(\d+)$/.exec(name)
  return match?.[1] === String(uid)
}

/** Notes a mirror's name, so {@link offlineCopiesOf} finds it where the browser cannot list databases. */
export function rememberOfflineCopy(name: string): void {
  openedInThisTab.add(name)
  const remembered = readRemembered()
  if (!remembered.includes(name)) {
    writeRemembered([...remembered, name])
  }
}

/**
 * The offline copies the account `uid` stores in this browser.
 *
 * - Listed by `indexedDB.databases()`; where that is missing or fails, the
 *   remembered mirror names stand in.
 * - A copy that cannot be read counts as unsynced, so the user is asked.
 */
export async function offlineCopiesOf(uid: number): Promise<OfflineCopy[]> {
  const names = (await databaseNames()).filter(name => isMirrorOf(name, uid))
  return Promise.all(names.map(async name => ({
    name,
    unsynced: await holdsUnsyncedEdits(name).catch(() => true),
  })))
}

/** Deletes the given offline copies, each on its own; none waits past the timeout. */
export async function deleteOfflineCopies(copies: OfflineCopy[]): Promise<void> {
  const results = await Promise.allSettled(copies.map(async copy => request(indexedDB.deleteDatabase(copy.name))))
  const deleted = copies.filter((_copy, index) => results[index]!.status === 'fulfilled')
  for (const copy of deleted) {
    openedInThisTab.delete(copy.name)
  }
  const deletedNames = deleted.map(copy => copy.name)
  writeRemembered(readRemembered().filter(name => !deletedNames.includes(name)))
}

/** This browser's database names, or the remembered mirror names where it cannot list them. */
async function databaseNames(): Promise<string[]> {
  try {
    const databases = await withTimeout(indexedDB.databases())
    return databases.map(database => database.name ?? '')
  }
  catch {
    return [...new Set([...openedInThisTab, ...readRemembered()])]
  }
}

/** Whether a mirror has its {@link UNSYNCED_SINCE_KEY} set. */
async function holdsUnsyncedEdits(name: string): Promise<boolean> {
  const db = await request(indexedDB.open(name))
  try {
    if (!db.objectStoreNames.contains(CUSTOM_STORE)) {
      return false
    }
    const store = db.transaction(CUSTOM_STORE).objectStore(CUSTOM_STORE)
    const since = await request(store.get(UNSYNCED_SINCE_KEY))
    return !!since
  }
  finally {
    db.close()
  }
}

/** The remembered mirror names; none where localStorage is not there. */
function readRemembered(): string[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(REMEMBERED_KEY) ?? '[]')
    return Array.isArray(names) ? names.filter(name => typeof name === 'string') : []
  }
  catch {
    return []
  }
}

/** Stores the remembered mirror names, where localStorage is there. */
function writeRemembered(names: string[]): void {
  try {
    if (names.length === 0) {
      localStorage.removeItem(REMEMBERED_KEY)
    }
    else {
      localStorage.setItem(REMEMBERED_KEY, JSON.stringify(names))
    }
  }
  catch {
    // Not there: the names opened in this tab still count.
  }
}

/** Settles with an IndexedDB request, or rejects after {@link REQUEST_TIMEOUT_MS}. */
function request<T>(req: IDBRequest<T>): Promise<T> {
  return withTimeout(new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}

/** Rejects when the promise has not settled after {@link REQUEST_TIMEOUT_MS}. */
function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('IndexedDB request timed out')), REQUEST_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}
