import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Node as PMNode } from '@tiptap/pm/model'
import { blockIdOf, holdsNothing, ID_BEARING_TYPES, resolveSharedIds, REVIEW_STEPS, type ReviewStep, fieldReviewKey } from '#shared/page-blocks'
import type { Connection } from '@hocuspocus/server'
import { TITLE_KEY } from '#shared/entity-fields'
import type { CoAuthor } from './commit'

/**
 * Who wrote which block in a live session — witnessed by this server (ADR 0002).
 *
 * Every update arrives on a websocket authenticated against Drupal, so the
 * connection knows whose keystrokes it carries; no client says. A pass at each
 * writer boundary diffs content prints and adds the writer to each changed
 * block's set. The set is monotone within a block's open episode: re-adding a
 * writer is a no-op, agents are members like anyone else and carry their
 * `agent` client, and the human who reworks an agent's block is added while the agent
 * stays — so the agent step holds through the rework.
 *
 * A checkpoint states the whole set per changed block, and Drupal unions it in
 * (idempotent) and seeds four-eyes from it. Per-uid character totals live on
 * this ledger only, to elect the acting account for a checkpoint nobody
 * triggered; they are never persisted, stated or stored.
 * Blocks whose bytes are back to what Drupal stores open no episode.
 */

/** A peer of one document. */
export interface AttributionPeer {
  uid: number
  name?: string
  /** Agent client's UUID. Non-null marks an agent writer. */
  agent?: string | null
  /** Agent client's label, for display only ("fago via Claude"). */
  via?: string | null
}

/** A block's writer, as the checkpoint states it to Drupal. */
export interface StatedWriter {
  uid: number
  /** Agent client's UUID; null for a direct write. */
  agent: string | null
}

/** A block's writer: keyed on account and agent client, `via` for display. */
export interface WriterRef extends StatedWriter {
  via: string | null
}

/** Stable identity of a writer — union membership is by this key. */
export function writerKey(w: { uid: number, agent?: string | null }): string {
  return JSON.stringify([w.uid, w.agent ?? null])
}

/** A writer as stored and stated: account and agent client only. */
function statedWriter(w: StatedWriter): StatedWriter {
  return { uid: w.uid, agent: w.agent ?? null }
}

/**
 * A persisted writer back as a ledger entry, or null when it names nobody.
 *
 * An agent writer with a label and no client cannot raise the agent step, so it
 * is dropped: its block lands unaccounted and waits for a sign-off (ADR 0004).
 */
function restoredWriter(w: Partial<WriterRef> | null | undefined): WriterRef | null {
  if (typeof w?.uid !== 'number' || w.uid <= 0) return null
  if (w.via && !w.agent) return null
  return { uid: w.uid, agent: w.agent ?? null, via: w.via ?? null }
}

/** One block a writer touched, and by how much (feeds the author election). */
export interface BlockTouch {
  id: string
  chars: number
}

/** A block's print: sha256 of its serialized ProseMirror JSON. Prints are only compared. */
function printOf(serialized: string): string {
  return createHash('sha256').update(serialized).digest('hex')
}

/**
 * What one block held at a pass. `print` is whether it moved (a hash of its
 * whole content, so a same-length rewrite counts); `chars` feeds the election; `index`
 * answers which occurrence of a shared id this is — see {@link blockPrints}.
 */
export interface BlockPrint {
  chars: number
  print: string
  index: number
  /** Whether the block holds nothing Drupal would store ({@link holdsNothing}). */
  empty: boolean
}

/** A block's monotone writer set within its open episode. */
export interface BlockWriters {
  /** writerKey => writer. */
  writers: Map<string, WriterRef>
}

/**
 * One peer's sign-off, as the server recorded it.
 *
 * Never read out of what peers write: a Y.Doc is a shared buffer every peer
 * may write, and awareness is client-declared, so the only identity worth carrying
 * is the one the connection authenticated with (ADR 0001/0004). Drupal applies
 * the review rules to it; this side only says who signed off what.
 */
export interface ReviewAction {
  /** The review item signed off — a block id, or a key the document has no node for. */
  item: string
  /** The review step signed off. */
  step: ReviewStep
  /** The account the connection belongs to. */
  uid: number
  /** The item's print at the sign-off, `null` for one the document holds no
   *  block for. A block edited since is a different block. */
  print: string | null
}

/**
 * One stateless message read as the sign-offs this server will carry.
 *
 * The message names one `item`/`step`, or several as `items` — a "sign off
 * all" is one message, so it rides one checkpoint and one revision.
 *
 * The uid is the connection's and nothing else: the message says what was
 * written, never who wrote it. A seat with no authenticated account — an
 * agent's in-process connection — therefore signs nothing off, which is the
 * whole point of the agent step (ADR 0003).
 *
 * @param payload The raw stateless message.
 * @param uid The account the connection authenticated as.
 * @param printOf The document's current print for a review item: a string for
 *   a block it holds, `null` for a review item it holds no block for — a
 *   removed block or the title — and `undefined` for a key that is neither,
 *   which is not carried.
 */
export function reviewActionsFrom(
  payload: string,
  uid: number,
  printOf: (item: string) => string | null | undefined,
): ReviewAction[] {
  let message: { type?: unknown, item?: unknown, step?: unknown, items?: unknown }
  try {
    message = JSON.parse(payload)
  }
  catch {
    return []
  }
  if (message?.type !== 'review.approve' || uid <= 0) return []
  const asked = Array.isArray(message.items) ? message.items : [message]
  const actions = new Map<string, ReviewAction>()
  for (const entry of asked as Array<{ item?: unknown, step?: unknown }>) {
    const item = typeof entry?.item === 'string' ? entry.item : ''
    const step = entry?.step as ReviewStep
    if (item === '' || !REVIEW_STEPS.includes(step)) continue
    const print = printOf(item)
    if (print !== undefined) actions.set(`${step}:${item}`, { item, step, uid, print })
  }
  return [...actions.values()]
}

/** One document's accounting. */
export interface Ledger {
  /** Each block as of the last pass. Meaningless until hydrated. */
  baseline: Map<string, BlockPrint>
  /**
   * Whether {@link baseline} describes content this server has seen. False
   * until {@link hydrateLedger} runs: an unhydrated ledger reads the whole
   * document as growth, so it must credit nobody rather than the first peer.
   */
  hydrated: boolean
  /** Open episodes: block id => the writers who changed it since Drupal's copy. */
  sets: Map<string, BlockWriters>
  /** Each block's print as Drupal last stored it. A block back to this opens no episode. */
  committed: Map<string, string>
  /**
   * Who changed each pending frontmatter field: field key => writers by
   * {@link writerKey}.
   *
   * The block pass measures text and cannot see a field edit, so this is the
   * fields lane's own accounting. Membership only. A field's writers are
   * dropped once it matches Drupal again.
   */
  fieldWriters: Map<string, Map<string, WriterRef>>
  /**
   * File UUID => the account that added it to the session's page files.
   * Drupal checks that account's rights on the file, not the acting one's.
   */
  fileAdders: Map<string, number>
  /** The peers that authenticated for this document. */
  peers: Map<number, AttributionPeer>
  /** uid => characters this session, for electing the acting account. */
  totals: Map<number, number>
  /** Whose edits the next pass credits. */
  writer: WriterRef | null
  /** Sign-offs waiting for the checkpoint that carries them to Drupal. */
  actions: ReviewAction[]
}

export function newLedger(): Ledger {
  return {
    baseline: new Map(),
    hydrated: false,
    sets: new Map(),
    committed: new Map(),
    fieldWriters: new Map(),
    fileAdders: new Map(),
    peers: new Map(),
    totals: new Map(),
    writer: null,
    actions: [],
  }
}

/**
 * Every id-bearing top-level block as this pass finds it, keyed by block id.
 *
 * Blocks without an id are skipped — nothing can flag, approve or credit what
 * it cannot name. A component fence is measured over its whole subtree. The
 * print hashes the block's ProseMirror JSON, exactly what the commit serializes
 * from, so every edit Drupal's byte diff will see moves this print first.
 *
 * ## Two blocks wearing one id
 *
 * A client can hand in two top-level blocks under one id. An id names one
 * block — its set, comments and sign-offs are all keyed on it — so only one
 * occurrence keeps it. `prior` (the last pass's print for that id, chained back
 * to the block Drupal stores) names the incumbent; the commit re-mints the rest
 * (see {@link sharedIdKeepers}), and they are indexed here under the id the
 * commit gives them ({@link resolveSharedIds}). So the copy is a block of its
 * own from the pass that sees it appear, credited to whoever made it, and its
 * print is the one Drupal will store. Where no occurrence holds the prior
 * print, or several do, the occurrence that kept it last pass decides (its
 * `index`), then document order. So typing on into the original keeps its id
 * while a copy sits above it. A byte-identical decoy placed first on a block
 * that wore its id alone takes the id, and the real block is re-minted back
 * into review — accepted, not prevented: the text under the id is still what was
 * signed off, its set still credits its writers, and any later edit reopens
 * four-eyes, so nothing unreviewed publishes.
 */
export function blockPrints(doc: PMNode, prior?: ReadonlyMap<string, BlockPrint>): Map<string, BlockPrint> {
  const wearers = new Map<string, BlockPrint[]>()
  const blocks: { id: string | null, node: PMNode, print: BlockPrint | null }[] = []
  doc.forEach((node) => {
    const id = ID_BEARING_TYPES.has(node.type.name) ? blockIdOf(node) : null
    if (id === null) {
      blocks.push({ id, node, print: null })
      return
    }
    const worn = wearers.get(id)
    const print: BlockPrint = {
      chars: node.textContent.length,
      print: printOf(JSON.stringify(node.toJSON())),
      index: worn?.length ?? 0,
      empty: holdsNothing(node),
    }
    if (worn) worn.push(print)
    else wearers.set(id, [print])
    blocks.push({ id, node, print })
  })

  const kept = new Map<string, BlockPrint>()
  for (const [id, worn] of wearers) kept.set(id, incumbent(worn, prior?.get(id)))

  const named = resolveSharedIds(blocks.map(b => b.id), sharedIdKeepers(kept))
  const prints = new Map<string, BlockPrint>()
  blocks.forEach(({ id, node, print }, at) => {
    const as = named[at]
    if (id === null || print === null || as === null || as === undefined) return
    prints.set(as, as === id
      ? print
      : { ...print, index: 0, print: printOf(JSON.stringify({ ...node.toJSON(), attrs: { ...node.attrs, id: as } })) })
  })
  return prints
}

/** Which of the blocks wearing one id this index describes. */
function incumbent(worn: BlockPrint[], held: BlockPrint | undefined): BlockPrint {
  if (worn.length === 1 || held === undefined) return worn[0]!
  const holders = worn.filter(print => print.print === held.print)
  return holders.length === 1 ? holders[0]! : worn[held.index] ?? worn[0]!
}

/**
 * The occurrence that keeps each shared id — the commit's instruction, as
 * `id` => index in document order. Handed over rather than re-derived so the
 * two ends of the seam cannot disagree; exact because the checkpoint pass is
 * synchronous and `commitDocument` serializes before its first await.
 */
export function sharedIdKeepers(baseline: ReadonlyMap<string, BlockPrint>): Map<string, number> {
  const keepers = new Map<string, number>()
  for (const [id, print] of baseline) {
    if (print.index !== 0) keepers.set(id, print.index)
  }
  return keepers
}

/**
 * The occurrences of shared ids the commit re-names, as top-level index =>
 * `{ from, to }`, resolved as {@link blockPrints} indexes them against
 * `baseline`. The checkpoint writes them into the live document.
 */
export function sharedIdRenames(doc: PMNode, baseline: ReadonlyMap<string, BlockPrint>): Map<number, { from: string, to: string }> {
  const ids: (string | null)[] = []
  doc.forEach(node => ids.push(ID_BEARING_TYPES.has(node.type.name) ? blockIdOf(node) : null))
  const renames = new Map<number, { from: string, to: string }>()
  resolveSharedIds(ids, sharedIdKeepers(baseline)).forEach((to, at) => {
    const from = ids[at]
    if (from && to && to !== from) renames.set(at, { from, to })
  })
  return renames
}

/**
 * Blocks whose print moved between two passes, with their growth.
 *
 * A block the pass no longer finds moved too: taking a block out is a change
 * to what the page says, and the only trace of it is its absence, so it is
 * named here or by nothing. It grew by nothing, so it elects no author.
 */
export function diffTouched(baseline: Map<string, BlockPrint>, current: Map<string, BlockPrint>): BlockTouch[] {
  const out: BlockTouch[] = []
  for (const [id, now] of current) {
    const before = baseline.get(id)
    if (before?.print === now.print) continue
    out.push({ id, chars: Math.max(0, now.chars - (before?.chars ?? 0)) })
  }
  for (const id of baseline.keys()) {
    if (!current.has(id)) out.push({ id, chars: 0 })
  }
  return out
}

/**
 * Takes the document as the ledger's starting point, crediting nobody for it.
 *
 * Run once the content is genuinely in hand (fragment loaded, or the first
 * peer's hydration applied) — against a merely-empty document it would baseline
 * at zero and hand the hydration that follows to whoever sent it. It is also
 * this session's first answer to what Drupal holds: nothing is written yet, so
 * the opening content is it.
 */
export function hydrateLedger(ledger: Ledger, doc: PMNode): void {
  ledger.baseline = blockPrints(doc)
  ledger.committed = new Map([...ledger.baseline].map(([id, { print }]) => [id, print]))
  ledger.hydrated = true
}

/**
 * The durable half of the ledger, as it rides inside the document (ADR 0005).
 *
 * Persisted with the document's own snapshot, so a restart restores the open
 * episodes and what Drupal last stored — an undelivered window survives and
 * is stated by the next session's first checkpoint, still naming the
 * original writers, and a sign-off still waiting for its checkpoint. Baseline,
 * totals and writer are per-process and are rebuilt live.
 */
export interface LedgerSnapshot {
  sets: Record<string, WriterRef[]>
  /** Block id => print Drupal last stored. */
  committed: Record<string, string>
  /**
   * Pending field changes' writers by field key — the fields lane's
   * undelivered window. A plain list holds the title's writers.
   */
  fieldWriters?: Record<string, WriterRef[]> | WriterRef[]
  /** File UUID => who added it, for files not yet stated to Drupal. */
  fileAdders?: Record<string, number>
  /** Sign-offs waiting for their checkpoint. */
  actions?: ReviewAction[]
  /** uid => name of the accounts the snapshot names. */
  peers?: Record<number, string | undefined>
}

/** HMAC of a serialized snapshot, bound to the document it was written for. */
export function snapshotSignature(key: string, documentName: string, serialized: string): string {
  return createHmac('sha256', key).update(`${documentName}\n${serialized}`).digest('hex')
}

/** Whether a stored snapshot is this server's writing for this document. */
export function snapshotVerifies(key: string, documentName: string, serialized: string, signature: string): boolean {
  if (key === '') return false
  const expected = snapshotSignature(key, documentName, serialized)
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}

/** The durable half of the ledger, for persisting beside the document. */
export function ledgerSnapshot(ledger: Ledger): LedgerSnapshot {
  const sets: Record<string, WriterRef[]> = {}
  for (const [id, set] of ledger.sets) {
    sets[id] = [...set.writers.values()].map(w => ({ uid: w.uid, agent: w.agent, via: w.via }))
  }
  return {
    sets,
    committed: Object.fromEntries(ledger.committed),
    fieldWriters: Object.fromEntries([...ledger.fieldWriters].map(([key, writers]) => [
      key,
      [...writers.values()].map(w => ({ uid: w.uid, agent: w.agent, via: w.via })),
    ])),
    fileAdders: Object.fromEntries(ledger.fileAdders),
    actions: ledger.actions.map(({ item, step, uid, print }) => ({ item, step, uid, print })),
    peers: Object.fromEntries([...namedUids(ledger)]
      .filter(uid => ledger.peers.has(uid))
      .map(uid => [uid, ledger.peers.get(uid)!.name])),
  }
}

/** The accounts the durable half names: writers, file adders and sign-offs. */
function namedUids(ledger: Ledger): Set<number> {
  const uids = new Set<number>()
  for (const set of ledger.sets.values()) {
    for (const writer of set.writers.values()) uids.add(writer.uid)
  }
  for (const writer of allFieldWriters(ledger)) uids.add(writer.uid)
  for (const uid of ledger.fileAdders.values()) uids.add(uid)
  for (const action of ledger.actions) uids.add(action.uid)
  return uids
}

/**
 * Restores the durable half into a fresh ledger, against the loaded document.
 *
 * `committed` is what Drupal held; the document may legitimately be ahead of
 * it — that difference IS the undelivered window. A persisted set whose block
 * exists neither in the document nor in Drupal's record is corruption and is
 * dropped to unwitnessed (ADR 0004): a window can only state blocks the
 * document still shows.
 */
export function adoptSnapshot(ledger: Ledger, doc: PMNode, snap: LedgerSnapshot): void {
  ledger.baseline = blockPrints(doc)
  ledger.committed = new Map(Object.entries(snap.committed))
  ledger.sets = new Map()
  for (const [id, writers] of Object.entries(snap.sets)) {
    if (!ledger.baseline.has(id) && !(id in snap.committed)) continue
    const set: BlockWriters = { writers: new Map() }
    for (const w of writers) {
      const writer = restoredWriter(w)
      if (writer) set.writers.set(writerKey(writer), writer)
    }
    if (set.writers.size > 0) ledger.sets.set(id, set)
  }
  ledger.fieldWriters = new Map()
  // A plain list is the whole lane's writers; the title is the item it states.
  const byField = Array.isArray(snap.fieldWriters)
    ? { [TITLE_KEY]: snap.fieldWriters }
    : snap.fieldWriters ?? {}
  for (const [key, writers] of Object.entries(byField)) {
    if (!Array.isArray(writers)) continue
    for (const w of writers) {
      const writer = restoredWriter(w)
      if (writer) recordFieldWriter(ledger, key, writer)
    }
  }
  ledger.fileAdders = new Map()
  for (const [uuid, uid] of Object.entries(snap.fileAdders ?? {})) {
    if (typeof uid === 'number' && uid > 0) ledger.fileAdders.set(uuid, uid)
  }
  // A sign-off without a print is tied to no content: a replayed older
  // snapshot would revive it.
  ledger.actions = (snap.actions ?? []).filter(action => action.print !== null)
  // A peer that authenticated live already is the newer word on its name.
  for (const [key, name] of Object.entries(snap.peers ?? {})) {
    const uid = Number(key)
    if (!ledger.peers.has(uid)) ledger.peers.set(uid, { uid, name })
  }
  ledger.hydrated = true
}

/**
 * Adds the ledger's current writer to each block it changed since the last
 * pass, and returns those touches for the caller.
 *
 * Credits nobody, only advancing the baseline, when the ledger is unhydrated,
 * has no writer, or nothing moved. Union semantics make the add idempotent: a
 * writer already in a block's set is unchanged, so a block reworked by several
 * passes of one peer accrues them once. Agents are seated like anyone else and
 * enter with their `agent` (ADR 0003).
 */
export function creditWriter(ledger: Ledger, doc: PMNode): { peer: AttributionPeer | null, touches: BlockTouch[] } {
  const current = blockPrints(doc, ledger.baseline)
  const touches = ledger.hydrated ? diffTouched(ledger.baseline, current) : []
  ledger.baseline = current

  const writer = ledger.writer
  const peer = writer === null ? null : ledger.peers.get(writer.uid) ?? null
  if (!peer || writer === null || touches.length === 0) return { peer: null, touches: [] }

  const key = writerKey(writer)
  const ref: WriterRef = { uid: writer.uid, agent: writer.agent, via: writer.via }
  for (const { id, chars } of touches) {
    const set = ledger.sets.get(id) ?? { writers: new Map() }
    set.writers.set(key, ref)
    ledger.sets.set(id, set)
    ledger.totals.set(writer.uid, (ledger.totals.get(writer.uid) ?? 0) + chars)
  }
  return { peer: { uid: peer.uid, name: peer.name, agent: writer.agent, via: writer.via }, touches }
}

/**
 * The account an incoming update is written by, or null for one carrying no
 * identity (a server `_meta` write, or a seat-less agent write).
 *
 * A client update carries `{ source: 'connection', connection }`, whose context
 * is what onAuthenticate returned — Drupal-derived, never client-declared. An
 * agent seat rides the transaction tag (`AgentOrigin.seat`), carrying the
 * account and its agent client. Anything unrecognised is nobody: guessing is how a
 * write ends up credited to whoever typed last.
 */
export function writerOfOrigin(origin: unknown): WriterRef | null {
  const tagged = origin as {
    source?: string
    connection?: { context?: unknown }
    context?: unknown
    agent?: boolean
    seat?: AttributionPeer | null
  } | null
  if (tagged?.agent === true) {
    const seat = tagged.seat
    return seat && Number.isFinite(seat.uid) && seat.uid > 0
      ? { uid: seat.uid, agent: seat.agent ?? null, via: seat.via ?? null }
      : null
  }
  const ctx = (tagged?.source === 'connection' ? tagged.connection?.context : tagged?.context) as
    { user?: { uid?: number } } | undefined
  const uid = Number(ctx?.user?.uid)
  return Number.isFinite(uid) && uid > 0 ? { uid, agent: null, via: null } : null
}

/** The socket of the client connection an update came in on, or null for any other origin. */
export function socketOfOrigin(origin: unknown): string | null {
  const tagged = origin as { source?: string, connection?: Connection } | null
  return tagged?.source === 'connection' ? tagged.connection?.socketId ?? null : null
}

/**
 * Whether a transaction is somebody writing, as opposed to this server keeping
 * its own books. Hocuspocus tags a peer's or direct connection's transaction;
 * the server's own `_meta` writes carry no origin. Only the first is a writer
 * boundary — treating a `_meta` write as one would reset the writer to nobody.
 */
export function isPeerUpdate(origin: unknown): boolean {
  const source = (origin as { source?: unknown } | null)?.source
  return source === 'connection' || source === 'local' || source === 'redis'
}

/** Books the files a writer added to the session's page files. */
export function recordFileAdders(ledger: Ledger, uuids: string[], writer: WriterRef | null): void {
  if (!writer) return
  for (const uuid of uuids) ledger.fileAdders.set(uuid, writer.uid)
}

/**
 * Everything a checkpoint states about its window (ADR 0002): the writer set
 * per changed block, and the human the revision is filed under.
 *
 * Only blocks whose bytes differ from Drupal's copy are stated — text typed and
 * taken back opens no episode. The set is exhaustive for those: a block Drupal
 * calls changed that no set names is writing this server never witnessed, and
 * Drupal stamps it an empty set — approvable by anyone who may review the
 * page, healed by an identified edit. The per-block statement is membership only — `{uid, agent}`,
 * no amounts (ADR 0002). The character totals that elect the author live
 * per-uid on the ledger and go no further. The author is the peer with the most
 * characters this session (a human by construction), falling back to the last
 * writer, then to nobody.
 *
 * A review item is not always a block the document holds: a removed block is
 * stated under its own id with no print, and a frontmatter field under
 * {@link fieldReviewKey}. Drupal reviews both, so both need their writers
 * named, or four-eyes holds nobody out of their sign-off.
 */
export interface SessionWindow {
  /** Review item => its writer set (membership only). */
  blocks: Record<string, StatedWriter[]>
  /** The human this revision is filed under. */
  author: AttributionPeer | null
  /** Everyone the window carries, for the revision log — text and fields both,
   *  each with the agent label it wrote under. */
  coAuthors: CoAuthor[]
  /** Block id => the print stated for it, `null` for one Drupal's body no
   *  longer holds, for the discharge print-comparison. */
  stated: Map<string, string | null>
  /** The sign-offs this checkpoint carries, on items still holding their print. */
  actions: { item: string, step: ReviewStep, uid: number }[]
  /** The ledger's sign-offs the window read, carried or dropped. */
  read: ReviewAction[]
  /** File UUID => who added it to the page files. */
  files: Record<string, number>
}

/**
 * A block's print as a window states it, `null` for one Drupal's body does not
 * hold — a block the document dropped, and one emptied to what Drupal's
 * segmentation drops ({@link holdsNothing}). Both read the same way on
 * Drupal's side: the id left the body, so the change under review is a removal.
 */
function statedPrint(ledger: Ledger, id: string): string | null {
  const at = ledger.baseline.get(id)
  return at === undefined || at.empty ? null : at.print
}

/** Whether a block's content is back to what Drupal already holds. */
function backToStored(ledger: Ledger, id: string): boolean {
  return (ledger.committed.get(id) ?? null) === statedPrint(ledger, id)
}

/** Drops open-episode sets for blocks back to Drupal's stored content. */
function pruneStored(ledger: Ledger): void {
  for (const id of ledger.sets.keys()) {
    if (backToStored(ledger, id)) ledger.sets.delete(id)
  }
}

/**
 * `dirtyFields` are the frontmatter keys that differ from what Drupal holds.
 * The caller has the document, so it is the one that can tell.
 */
export function sessionWindow(ledger: Ledger, dirtyFields: readonly string[] = []): SessionWindow {
  const blocks: Record<string, StatedWriter[]> = {}
  const stated = new Map<string, string | null>()
  const byUid = new Map<number, AttributionPeer>()
  // Keyed by writer, not by account: one person may write both in a seat and
  // through an agent, and only the second is named in the log.
  const writing = new Map<string, WriterRef>()

  for (const [id, set] of ledger.sets) {
    if (backToStored(ledger, id)) continue
    // A block gone from Drupal's body has no print to state. Its writers are
    // stated all the same: Drupal reviews the removal, and a change whose
    // writers nobody states holds nobody out of its sign-off (ADR 0004).
    const print = statedPrint(ledger, id)
    blocks[id] = [...set.writers.values()].map(statedWriter)
    stated.set(id, print)
    for (const w of set.writers.values()) {
      const peer = ledger.peers.get(w.uid)
      if (!peer) continue
      byUid.set(w.uid, peer)
      writing.set(writerKey(w), w)
    }
  }
  // A field edit moves no block, so it reaches the log through its own lane.
  // It reaches the review model through the same lane: every frontmatter field
  // is reviewed like a block, and Drupal needs its writers named or the change
  // lands unaccounted. The author election below weighs text and is untouched.
  for (const key of dirtyFields) {
    const writers = ledger.fieldWriters.get(key)
    if (writers?.size) blocks[fieldReviewKey(key)] = [...writers.values()].map(statedWriter)
  }
  for (const w of allFieldWriters(ledger)) {
    if (ledger.peers.has(w.uid)) writing.set(writerKey(w), w)
  }

  // Most characters this session first; a tie goes to the last writer, then the
  // lower uid — so the same window always names the same author.
  const ranked = [...byUid.values()].sort((a, b) =>
    (ledger.totals.get(b.uid) ?? 0) - (ledger.totals.get(a.uid) ?? 0)
    || Number(b.uid === ledger.writer?.uid) - Number(a.uid === ledger.writer?.uid)
    || a.uid - b.uid,
  )
  const author = ranked[0] ?? (ledger.writer === null ? null : ledger.peers.get(ledger.writer.uid) ?? null)
  const named = [...writing.values()].sort((a, b) =>
    (ledger.totals.get(b.uid) ?? 0) - (ledger.totals.get(a.uid) ?? 0)
    || Number(b.uid === ledger.writer?.uid) - Number(a.uid === ledger.writer?.uid)
    || a.uid - b.uid
    || (a.agent ?? '').localeCompare(b.agent ?? ''),
  )
  // A sign-off answers for the text the reviewer read. Edited since, it is not
  // that text any more, and the edit has re-opened the step anyway — so the
  // action is dropped here rather than sent for Drupal to puzzle over. An item
  // the document holds no block for was read as `null` and still reads so.
  const read = [...ledger.actions]
  const actions = read
    .filter(a => statedPrint(ledger, a.item) === a.print)
    .map(({ item, step, uid }) => ({ item, step, uid }))

  return {
    blocks,
    read,
    author: author ?? null,
    coAuthors: named.map(w => ({
      name: ledger.peers.get(w.uid)?.name ?? `uid ${w.uid}`,
      via: w.via,
    })),
    stated,
    actions,
    files: Object.fromEntries(ledger.fileAdders),
  }
}

/**
 * The statement a checkpoint carries.
 *
 * Every checkpoint states one, over this server's own connection (ADR 0001).
 * Drupal credits from the set, an `agent` entry raising the agent step, so an
 * agent's writing is stated here like anyone else's (ADR 0003).
 *
 * `acting` is who the write is performed as: the peer who triggered it, or —
 * where nobody did — the human the window elected. Drupal switches to them, so
 * the write answers to their rights and not to this server's.
 *
 * `actions` are the sign-offs peers made during the window, each under the
 * uid of the connection it arrived on. Drupal decides what each may record.
 *
 * `files` names who added each file to the page files. Drupal attaches a file
 * the page does not hold only when that account owns it and may download it.
 *
 * An empty window is still stated. It is what a checkpoint says when its
 * ledger was lost, and the changed blocks it cannot name are exactly ADR
 * 0004's unaccounted case — held until somebody signs them off or an
 * identified edit re-stamps them. Stating it keeps that text off the service
 * account.
 */
export function collabWritePayload(
  window: SessionWindow,
  acting: number | null,
): {
  actingUid: number | null
  coAuthors: CoAuthor[]
  blocks: SessionWindow['blocks']
  actions: SessionWindow['actions']
  files: SessionWindow['files']
} {
  return {
    actingUid: acting ?? window.author?.uid ?? null,
    coAuthors: window.coAuthors,
    blocks: window.blocks,
    actions: window.actions,
    files: window.files,
  }
}

/**
 * Drops exactly the blocks Drupal stored, leaving anything edited since.
 *
 * The committed print advances to the STATED print for every stated block —
 * that is what Drupal now holds, whatever happened here since. A block still
 * equal to it has landed and its set is dropped; one edited while the PATCH
 * was in flight keeps its set and rides the next checkpoint — and if that
 * in-flight edit is later undone, the block is back to Drupal's content and
 * opens no episode. Character totals reset: the next window elects its own
 * author (a re-stated block's writers keep membership, never amounts). Called
 * only for a checkpoint Drupal took; a window that never landed stays owed.
 */
export function dischargeWindow(ledger: Ledger, window: SessionWindow): void {
  for (const [id, statedPrint] of window.stated) {
    // A block stated as gone leaves the committed map: absent on both sides is
    // what backToStored() reads as landed, so the removal's set is dropped
    // instead of riding every checkpoint after it.
    if (statedPrint === null) ledger.committed.delete(id)
    else ledger.committed.set(id, statedPrint)
  }
  pruneStored(ledger)
  ledger.totals.clear()
  // Every sign-off this window carried has had Drupal's answer, and one it
  // dropped for a moved print will never become good again. One made while
  // the checkpoint ran rides the next one.
  ledger.actions = ledger.actions.filter(action => !window.read.includes(action))
  // Drupal has settled every file the window named. One added again since
  // keeps its newer adder.
  for (const [uuid, uid] of Object.entries(window.files)) {
    if (ledger.fileAdders.get(uuid) === uid) ledger.fileAdders.delete(uuid)
  }
}

/** Books a writer to one frontmatter field. */
export function recordFieldWriter(ledger: Ledger, key: string, writer: WriterRef): void {
  let writers = ledger.fieldWriters.get(key)
  if (!writers) {
    writers = new Map()
    ledger.fieldWriters.set(key, writers)
  }
  writers.set(writerKey(writer), writer)
}

/** Every field writer, once per field they changed. */
function allFieldWriters(ledger: Ledger): WriterRef[] {
  return [...ledger.fieldWriters.values()].flatMap(writers => [...writers.values()])
}

/**
 * Drops the writers of the fields that match Drupal again.
 *
 * Only for a field the window stated, or one that was already unchanged when
 * the window was taken. A field still dirty after the commit was edited while
 * the PATCH was in flight: its writers ride the next checkpoint.
 */
export function dischargeFieldWriters(
  ledger: Ledger,
  window: SessionWindow,
  dirtyAtWindow: readonly string[],
  dirtyNow: readonly string[],
): void {
  for (const key of ledger.fieldWriters.keys()) {
    if (dirtyNow.includes(key)) continue
    const stated = fieldReviewKey(key) in window.blocks
    if (stated || !dirtyAtWindow.includes(key)) ledger.fieldWriters.delete(key)
  }
}
