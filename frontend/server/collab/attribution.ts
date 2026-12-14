import * as Y from 'yjs'
import type { Hocuspocus } from '@hocuspocus/server'
import { initProseMirrorDoc } from '@tiptap/y-tiptap'
import type { Node as ProseNode } from '@tiptap/pm/model'
import { adoptSnapshot, blockPrints, creditWriter, hydrateLedger, isPeerUpdate, ledgerSnapshot, newLedger, recordFieldWriter, recordFileAdders, reviewActionsFrom, sharedIdRenames, snapshotSignature, snapshotVerifies, socketOfOrigin, writerKey, writerOfOrigin, type Ledger, type LedgerSnapshot, type WriterRef } from '../utils/collab-attribution'
import { isAgentOrigin } from '../utils/agent-peer'
import { editorSchema } from '#shared/editor/schema'
import { releaseTakes, stampCommentAuthors } from '../utils/collab-comments'
import { MarkMirror } from '../utils/collab-sidecar'
import { COLLAB_MARK_THROTTLE_MS } from '../utils/collab-timing'
import type { SeedOutcome } from '../utils/doc-seed'
import type { JoinAccount } from '../utils/collab-join'
import { readBlockMeta } from '#shared/page-blocks'
import { commentsRoot } from '#shared/block-comments'
import { fileArray, fileNameMap, hiddenFileMap, PAGE_FILE_KEYS } from '#shared/utils/page-files'
import type { PageFileKey } from '#shared/utils/files'

/** The document's body as ProseMirror sees it — the unit the ledger measures. */
export function proseDocOf(document: Y.Doc): ProseNode {
  return initProseMirrorDoc(document.getXmlFragment('default'), editorSchema).doc
}

/** Books the writer under each of the given file lists that holds one of the changed files. */
function bookFileListWriters(
  ledger: Ledger,
  document: Y.Doc,
  keys: readonly PageFileKey[],
  changed: Set<string>,
  writer: WriterRef | null,
): void {
  if (!writer) return
  for (const key of keys) {
    const listed = fileArray(document, key).toArray()
    if ([...changed].some(uuid => listed.includes(uuid))) recordFieldWriter(ledger, key, writer)
  }
}

/**
 * Who wrote which block, witnessed on this server's connections
 * (server/utils/collab-attribution.ts): one ledger per document, its signed
 * snapshot in the document (ADR 0005), and the comment takes per socket.
 *
 * Who a checkpoint acts as comes with its trigger or the window's election,
 * not from here: "whoever authenticated last" changes when a second editor
 * joins.
 */
export class CollabAttribution {
  private readonly ledgers = new Map<string, Ledger>()

  /** The takes on comment threads each connection wrote; they end with it. */
  private readonly takesBySocket = new WeakMap<Y.Doc, Map<string, Set<string>>>()

  /**
   * The live review-mark mirror: the flags an edit earns reach the session's
   * sidecar before the checkpoint that makes them durable.
   */
  private readonly markMirror: MarkMirror

  /**
   * @param snapshotKey
   *   The key the snapshot is signed with; empty signs and adopts nothing.
   */
  constructor(
    private readonly hp: Hocuspocus,
    private readonly snapshotKey: string,
  ) {
    this.markMirror = new MarkMirror({
      throttleMs: COLLAB_MARK_THROTTLE_MS,
      document: name => this.document(name) ?? null,
      ledger: name => this.ledgers.get(name) ?? null,
    })
  }

  /** The live document by name. */
  private document(documentName: string): Y.Doc | undefined {
    return this.hp.documents.get(documentName) as unknown as Y.Doc | undefined
  }

  /** The document's attribution ledger, created on first use. */
  ledgerFor(documentName: string): Ledger {
    let ledger = this.ledgers.get(documentName)
    if (!ledger) {
      ledger = newLedger()
      this.ledgers.set(documentName, ledger)
    }
    return ledger
  }

  /**
   * Names the account behind a socket, so the ledger can book what it writes.
   * Identity only: the checkpoint states the whole window itself.
   */
  addPeer(documentName: string, user: JoinAccount | null): void {
    if (user?.uid) {
      this.ledgerFor(documentName).peers.set(user.uid, { uid: user.uid, name: user.name })
    }
  }

  /**
   * Mirrors the ledger's durable half into the document (ADR 0005).
   *
   * The `_attribution` map rides the document's own SQLite snapshot, so open
   * episodes and Drupal's last-stored prints survive a restart with the text
   * they account for. The write carries no origin, so the boundary listener
   * ignores it.
   */
  persist(documentName: string, document: Y.Doc, ledger: Ledger): void {
    // An unsigned snapshot would be adopted on the word of whoever wrote it.
    if (!ledger.hydrated || this.snapshotKey === '') return
    const snap = ledgerSnapshot(ledger)
    const next = JSON.stringify(snap)
    const map = document.getMap('_attribution')
    if (map.get('snapshot') === next) return
    Y.transact(document, () => {
      map.set('snapshot', next)
      map.set('signature', snapshotSignature(this.snapshotKey, documentName, next))
    })
  }

  /**
   * The persisted durable half, or null when it is absent, unsigned, or not
   * this server's writing. A snapshot that fails verification or does not
   * parse is corruption: the ledger hydrates blind and the affected content
   * fails closed (ADR 0004).
   */
  private persisted(documentName: string, document: Y.Doc): LedgerSnapshot | null {
    if (this.snapshotKey === '') return null
    const map = document.getMap('_attribution')
    const serialized = map.get('snapshot')
    const signature = map.get('signature')
    if (typeof serialized !== 'string' || typeof signature !== 'string') return null
    if (!snapshotVerifies(this.snapshotKey, documentName, serialized, signature)) {
      console.error(`[collab] ${documentName}: attribution snapshot failed verification — dropped to unwitnessed`)
      return null
    }
    try {
      const parsed = JSON.parse(serialized) as LedgerSnapshot
      if (typeof parsed !== 'object' || parsed === null
        || typeof parsed.sets !== 'object' || parsed.sets === null
        || typeof parsed.committed !== 'object' || parsed.committed === null
        || !Object.values(parsed.sets).every(w => Array.isArray(w))
        || !Object.values(parsed.committed).every(v => typeof v === 'string')) {
        console.error(`[collab] ${documentName}: attribution snapshot malformed — dropped to unwitnessed`)
        return null
      }
      return parsed
    }
    catch {
      console.error(`[collab] ${documentName}: attribution snapshot unparsable — dropped to unwitnessed`)
      return null
    }
  }

  /**
   * Books writing to the connection that carried it, for one loaded document.
   *
   * Measured on Yjs's `beforeTransaction`, before the incoming update
   * integrates: hocuspocus's `onChange` fires after it, and would book a
   * newcomer's first burst to whoever typed before them. Costs one
   * fragment→ProseMirror conversion per writer change, plus the mark mirror's
   * throttled pass.
   */
  attach(documentName: string, document: Y.Doc, drupalBody: string | null, seedOutcome?: SeedOutcome): void {
    const ledger = this.ledgerFor(documentName)
    const fragment = document.getXmlFragment('default')

    // A field edit moves no block, so the print pass cannot see it. Seeding
    // and this server's own writes carry no origin and credit nobody.
    document.getMap('fields').observe((event, transaction) => {
      const writer = writerOfOrigin(transaction.origin)
      if (!writer) return
      for (const key of event.keysChanged) recordFieldWriter(ledger, key, writer)
    })

    // Who added each page file: Drupal checks that account's rights on it.
    // A page file field is reviewed like a frontmatter field, so its writers
    // are booked under its key too: its list, hidden flags and file names.
    for (const key of PAGE_FILE_KEYS) {
      fileArray(document, key).observe((event, transaction) => {
        const writer = writerOfOrigin(transaction.origin)
        const added = event.changes.delta.flatMap(change => (change.insert ?? []) as string[])
        recordFileAdders(ledger, added, writer)
        if (writer) recordFieldWriter(ledger, key, writer)
      })
    }
    hiddenFileMap(document).observe((event, transaction) => {
      bookFileListWriters(ledger, document, ['attachments'], event.keysChanged, writerOfOrigin(transaction.origin))
    })
    fileNameMap(document).observe((event, transaction) => {
      bookFileListWriters(ledger, document, PAGE_FILE_KEYS, event.keysChanged, writerOfOrigin(transaction.origin))
    })

    // A message is filed under whoever wrote it, not whoever it names.
    commentsRoot(document).observe((event, transaction) => {
      if (!isPeerUpdate(transaction.origin) && !isAgentOrigin(transaction.origin)) return
      const writer = writerOfOrigin(transaction.origin)
      const takes = stampCommentAuthors(event, writer && {
        ...writer,
        name: (isAgentOrigin(transaction.origin) ? transaction.origin.seat?.name : ledger.peers.get(writer.uid)?.name) ?? null,
      })
      const socketId = socketOfOrigin(transaction.origin)
      if (!takes.length || !socketId) return
      const bySocket = this.takesBySocket.get(document) ?? new Map<string, Set<string>>()
      this.takesBySocket.set(document, bySocket)
      const keys = bySocket.get(socketId) ?? new Set<string>()
      bySocket.set(socketId, keys)
      for (const key of takes) keys.add(key)
    })

    // The starting point, when it is knowable now:
    // - content restored from the snapshot store: adopt its signed accounting;
    // - a page Drupal says is empty: the first typing is real authorship;
    // - a page Drupal did not answer for stays unknown until a peer's fill
    //   lands (see the boundary listener), or the opener gets every block.
    // A load-time reset rewrote the body, so a stored snapshot is stale.
    const persisted = seedOutcome === 'reset' ? null : this.persisted(documentName, document)
    if (persisted && fragment.length > 0 && !ledger.hydrated) {
      adoptSnapshot(ledger, proseDocOf(document), persisted)
    }
    else if (fragment.length > 0 || drupalBody?.trim() === '') {
      hydrateLedger(ledger, proseDocOf(document))
      if (seedOutcome === 'reset') this.persist(documentName, document, ledger)
    }

    document.on('beforeTransaction', (transaction: Y.Transaction) => {
      // Only somebody writing is a writer boundary: a peer, or an out-of-seat
      // write (MCP tools, an agent's block write). This server's own `_meta`
      // writes carry no origin.
      if (!isPeerUpdate(transaction.origin) && !isAgentOrigin(transaction.origin)) return
      this.markMirror.schedule(documentName)
      // An out-of-seat actor authenticated no socket; the origin names it.
      const seat = isAgentOrigin(transaction.origin) ? transaction.origin.seat : null
      if (seat) ledger.peers.set(seat.uid, { uid: seat.uid, name: seat.name })
      const writer = writerOfOrigin(transaction.origin)
      // A tagged write is never a hydration, so an unhydrated ledger takes its
      // starting point here, before the agent's ops land.
      if (isAgentOrigin(transaction.origin) && !ledger.hydrated) {
        hydrateLedger(ledger, proseDocOf(document))
      }
      // An empty fragment about to be filled is the first peer hydrating the
      // page, not somebody typing it: baseline once the fill has landed.
      const hydrating = !ledger.hydrated && fragment.length === 0
      const changed = (writer === null ? null : writerKey(writer)) !== (ledger.writer === null ? null : writerKey(ledger.writer))
      if (changed) this.accountFor(documentName, true)
      ledger.writer = writer
      if (hydrating) {
        queueMicrotask(() => {
          // Only if a fill landed: a first sync may carry none, and a baseline
          // of the empty page would credit the opener with every block.
          if (fragment.length > 0) hydrateLedger(ledger, proseDocOf(document))
        })
      }
    })
  }

  /**
   * Re-takes the starting point after a reseed REWROTE the body.
   *
   * Only then: the rewrite carries no origin, so the boundary listener missed
   * it. On any other outcome re-hydrating would overwrite `committed` with the
   * prints of undelivered content and lose an owed window (ADR 0005).
   */
  rebaseAfterReseed(documentName: string, outcome: SeedOutcome): void {
    if (outcome !== 'reset') return
    const document = this.document(documentName)
    const ledger = this.ledgers.get(documentName)
    if (!document || !ledger?.hydrated) return
    hydrateLedger(ledger, proseDocOf(document))
    ledger.sets.clear()
    this.persist(documentName, document, ledger)
  }

  /**
   * Books the writing done since the last pass to the peer who did it.
   *
   * Runs at writer boundaries and before a checkpoint reads its window.
   * `deferPersist` is for a caller inside another transaction: the persist
   * is a Y transaction of its own.
   */
  accountFor(documentName: string, deferPersist = false): void {
    const document = this.document(documentName)
    const ledger = this.ledgers.get(documentName)
    if (!document || !ledger) return

    creditWriter(ledger, proseDocOf(document))
    const persist = () => this.persist(documentName, document, ledger)
    if (deferPersist) queueMicrotask(persist)
    else persist()
  }

  /**
   * Writes the ids the last pass resolved for shared ids into the live document.
   *
   * - Browsers never see a duplicate they would have to name.
   * - No origin: a rename is nobody's writing, and the prints do not move.
   */
  settleSharedIds(documentName: string): void {
    const document = this.document(documentName)
    const ledger = this.ledgers.get(documentName)
    if (!document || !ledger) return
    const renames = sharedIdRenames(proseDocOf(document), ledger.baseline)
    if (renames.size === 0) return
    const fragment = document.getXmlFragment('default')
    Y.transact(document, () => {
      for (const [at, { from, to }] of renames) {
        const element = fragment.get(at)
        if (element instanceof Y.XmlElement && element.getAttribute('id') === from) element.setAttribute('id', to)
      }
    })
    // Re-take the baseline: its record of which occurrence kept an id is spent.
    this.accountFor(documentName)
  }

  /**
   * Records a peer's sign-offs from a stateless message, under the uid the
   * connection authenticated as.
   *
   * The document and awareness are client-writable, so neither can carry who
   * signed off. The sign-off is kept on the ledger and its signed snapshot,
   * and goes to Drupal in the next checkpoint's statement.
   *
   * @returns Whether any sign-off was recorded.
   */
  recordSignOffs(documentName: string, uid: number, payload: string): boolean {
    const document = this.document(documentName)
    if (!document) return false
    const prints = blockPrints(proseDocOf(document))
    // A removal and the title are review items with no block: they read as
    // `null`, as the window states them, not as an unknown key.
    const items = new Set(Object.keys(readBlockMeta(document)))
    const actions = reviewActionsFrom(
      payload,
      uid,
      item => prints.get(item)?.print ?? (items.has(item) ? null : undefined),
    )
    if (actions.length === 0) return false
    const ledger = this.ledgerFor(documentName)
    ledger.actions.push(...actions)
    // The sign-off survives an unload or restart before its checkpoint lands.
    this.persist(documentName, document, ledger)
    return true
  }

  /** Ends the comment takes a closed connection held. */
  releaseSocketTakes(document: Y.Doc, socketId: string): void {
    const takes = this.takesBySocket.get(document)
    const keys = takes?.get(socketId)
    if (keys) {
      takes!.delete(socketId)
      releaseTakes(document, keys)
    }
  }

  /** Drops what was held for an unloaded document. */
  release(documentName: string): void {
    this.ledgers.delete(documentName)
    this.markMirror.stop(documentName)
  }

  /** Stops the mark mirror and books the last sliver of every document, for shutdown. */
  stopAll(): void {
    this.markMirror.stopAll()
    for (const documentName of this.hp.documents.keys()) this.accountFor(documentName)
  }
}
