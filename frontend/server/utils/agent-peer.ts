import { createError } from 'h3'
import { changePageFiles, embeddedFiles, liveFileLists, PAGE_FILE_KEYS, setFileHidden, type PageFileChange } from '#shared/utils/page-files'
import type { PageFileKey } from '#shared/utils/files'
import { filesBaseline } from './commit-files'
import { fieldsBaseline } from './doc-seed'
import * as Y from 'yjs'
import { removeAwarenessStates } from 'y-protocols/awareness'
import { absolutePositionToRelativePosition, initProseMirrorDoc, updateYFragment } from '@tiptap/y-tiptap'
import { Node as ProseNode } from '@tiptap/pm/model'
import type { JSONContent } from '@tiptap/core'
import type { Hocuspocus } from '@hocuspocus/server'
import { editorSchema } from '#shared/editor/schema'
import { contentOffsetOf } from '#shared/editor/content-offset'
import { parseMarkdownToJson } from '#shared/comark/markdown-engine'
import { mintAuthoredIds } from './agent-block-ids'
import { blockIdOf, isIdBearing } from '#shared/page-blocks'
import { actorLabel } from '#shared/utils/attribution'
import { TITLE_KEY, type FieldSpec, type FieldValues } from '#shared/entity-fields'
import {
  agentAwarenessUser,
  newClientId,
  presenceCarrier,
  publishAwareness,
  type AwareDoc,
  type PeerIdentity,
} from './agent-awareness'
import { blockSegmentsOfDoc, blockVersion } from './block-versions'
import { textChanged } from './comark-render'
import { blockAnchor, mintCommentId, quoteAnchor, readThreads, recordCommentMessage, type CommentAnchor, type CommentMessage, type CommentThread } from '#shared/block-comments'
import type { AgentPeerState, PeerCursor } from '#shared/utils/presence'
import type { ProseMirrorJSON } from './commit'
import type { AttributionPeer } from './collab-attribution'

/**
 * Agent-peer adapter — an agent editing a document the way a browser does.
 *
 * An agent never writes to Drupal directly. It joins the document's live
 * Y.js session as a peer (in-process, via hocuspocus `openDirectConnection`),
 * applies its edits as ordinary CRDT ops, and lets the existing commit service
 * persist them. Three properties fall out of that and are the whole point:
 *
 *   - a human editing the same document sees the agent's changes stream in
 *     live, and can undo/adjust them like any peer's;
 *   - the agent shows up in the presence strip while it works;
 *   - **no external-change banner** — the banner exists to announce writes
 *     that landed in Drupal *behind* the session's back, and an agent edit
 *     never is one.
 *
 * Joining is not authorization. `openDirectConnection` bypasses
 * `onAuthenticate` by construction (there is no handshake), so admission is
 * the session router's job (server/utils/session-router.ts) — and admission is
 * write control, because the Y.Doc is a shared buffer whose content some
 * peer's checkpoint eventually commits. Nothing in this file grants anything.
 */

/** The identity a session peer acts under, as the join gate resolved it. */
export interface AgentActor extends PeerIdentity {
  /** Bearer token — the carrier for every Drupal call in this session. */
  token?: string
}

/** How a session peer reads in a log or a revision message. */
export function agentLabel(actor: AgentActor): string {
  return actorLabel(actor.name, actor.via)
}

/**
 * Transaction origin tag on every op an agent writes.
 *
 * Y.js hands the origin to every observer, so anything downstream — a future
 * provenance sweep, a debug log, an extension deciding whether to react — can
 * tell agent ops from human ones without inspecting content.
 */
export interface AgentOrigin {
  agent: true
  /** "fago via Claude". */
  label: string
  /** Awareness client id this session publishes under. */
  clientId: number
  /**
   * The writer this session enters each touched block's set as (ADR 0002/0003),
   * or null when no account resolves. Carries `agent`: the client seats the
   * agent as a member, which is what raises the block's agent review step —
   * agent involvement then survives human rework rather than riding a
   * credential.
   */
  seat: AttributionPeer | null
}

/** Is this transaction origin an agent peer's? */
export function isAgentOrigin(origin: unknown): origin is AgentOrigin {
  return typeof origin === 'object' && origin !== null && (origin as AgentOrigin).agent === true
}

/**
 * The writer a session's ops enter the block sets as — see {@link AgentOrigin.seat}.
 *
 * Seats the resolved account carrying its agent client; that presence in the
 * set is what raises the agent review step (ADR 0002/0003).
 */
function seatOf(actor: AgentActor): AttributionPeer | null {
  return actor.uid > 0 ? { uid: actor.uid, name: actor.name, agent: actor.agent ?? null, via: actor.via } : null
}

/**
 * y-protocols evicts awareness states it has not heard from within its
 * outdated-timeout (30s) — browser peers keep themselves alive by re-setting
 * their local state on a timer. An agent has no such loop of its own, so an
 * open session republishes on this interval or the bot silently vanishes from
 * the strip mid-edit.
 */
const PRESENCE_REFRESH_MS = 10_000

/**
 * How long the agent's caret stays after its last write. Long enough for a
 * person in the page to see where the agent worked.
 */
const CARET_HOLD_MS = 20_000

/** What a write onto a session that already left the document is told. */
const SESSION_CLOSED = 'The editing session closed before this write reached it. Send it again.'

/**
 * Applies field values to the `fields` Y.Map as whole-key writes.
 *
 * Whole-key, never a partial mutation of a stored object: Y.Map is per-key
 * last-writer-wins (OKB-46), which is what lets an agent and a human edit
 * *different* fields concurrently without conflict and makes a same-field
 * collision converge instead of corrupt. A key whose value already matches is
 * skipped so an agent re-sending unchanged values produces no ops at all.
 *
 * Returns the keys actually written.
 */
export function applyFieldValues(doc: Y.Doc, values: FieldValues): string[] {
  const fields = doc.getMap('fields')
  const written: string[] = []
  for (const [key, value] of Object.entries(values)) {
    if (JSON.stringify(fields.get(key) ?? null) === JSON.stringify(value ?? null)) continue
    fields.set(key, value)
    written.push(key)
  }
  return written
}

/**
 * Applies a markdown body to the document's `default` fragment as a minimal
 * diff against what is already there — how a headless session is filled
 * from Drupal.
 *
 * `updateYFragment` (y-prosemirror's own reconciler, the one the browser
 * binding uses) touches only what differs, so blocks keep their Y.js identity
 * and any peer's cursor anchored in them keeps its position.
 *
 * It restores content that already exists in Drupal: no ids are stamped, and
 * the document serializes back to the same bytes.
 */
export function applyBodyMarkdown(doc: Y.Doc, body: JSONContent): void {
  const fragment = doc.getXmlFragment('default')
  const { meta } = initProseMirrorDoc(fragment, editorSchema)
  updateYFragment(doc, fragment, ProseNode.fromJSON(editorSchema, body), meta)
}

/**
 * The replacement content, with its first block wearing the id it replaces.
 *
 * A rewritten block is the same block: the sidecar keys its contributors and
 * its review history on that id, and minting a fresh one would silently
 * discard both and read as a delete plus an insert. Anything the replacement
 * adds beyond the first block is new and is minted for like any other authored
 * content.
 */
function keepId(replacement: JSONContent[], id: string): JSONContent[] {
  const [first, ...rest] = replacement
  if (!first) return replacement
  return [{ ...first, attrs: { ...(first.attrs ?? {}), id } }, ...rest]
}

/**
 * Applies block-level writes, leaving every block they do not name alone.
 *
 * Built on the same reconciler as {@link applyBodyMarkdown}: the ops are
 * resolved into a new top-level sequence and `updateYFragment` walks it against
 * what is there. So an unnamed block is not "restored to its old value" — it is
 * never written at all, its Y items keep their identity, and a peer with a
 * cursor in it keeps their position.
 *
 * Ops are applied in order against the sequence as the earlier ones left it,
 * so inserting after a block and then replacing it both refer to the block the
 * caller meant. An op naming no block lands after the last block the op before
 * it wrote — how a caller adds several new blocks in a row, none of which has
 * an id until this function mints one.
 *
 * A document with no blocks holds nothing an op could name, so its first op
 * needs no anchor and appends — the page a human created empty is filled the
 * same way as any other.
 *
 * `parsed` holds each op's markdown, parsed (`parseMarkdownToJson`).
 *
 * @returns
 *   The document written, and per op the ids of the blocks it wrote: a
 *   replacement's kept id, an insertion's id minted here, which is the
 *   caller's only way to learn it. {@link placedVersions} turns them into the
 *   versions the next op on those blocks sends as `expect`.
 *
 * @throws {UnknownBlockError}
 *   When an op names a block the document does not hold. Nothing is written —
 *   a half-applied set of block edits is worse than a refused one.
 * @throws {DuplicatedBlockError}
 *   When an op names an id two blocks wear: it names neither of them.
 * @throws {UnchainedBlockError}
 *   When an anchorless op follows one whose markdown wrote nothing.
 * @throws {UnanchoredBlockError}
 *   When the first op names no block and the document holds some.
 */
export function applyBlockOps(
  doc: Y.Doc,
  ops: BlockOp[],
  parsed: JSONContent[],
  authored = false,
): { written: ProseNode, placed: string[][] } {
  const fragment = doc.getXmlFragment('default')
  const { doc: before, meta } = initProseMirrorDoc(fragment, editorSchema)
  const json = before.toJSON() as JSONContent
  let content = [...(json.content ?? [])]

  // The nodes each op put into the sequence, by reference. An inserted block
  // has no id until the mint below, so its id is read back out of the minted
  // tree at the position the reference stands at.
  const placed: JSONContent[][] = []
  // What an anchorless op follows: the last node the op before it put in.
  let chained: JSONContent | undefined

  ops.forEach((op, index) => {
    const anchor = blockOpAnchor(op)
    // A document with no blocks holds nothing to name, so its first op needs
    // no anchor and appends. A broken chain stays a refusal even once the ops
    // have emptied the document: the caller meant to follow a block.
    const appends = anchor === null && !chained
    if (appends) {
      if (index > 0) throw new UnchainedBlockError(index)
      if (content.length > 0) throw new UnanchoredBlockError(index)
    }
    const at = appends
      ? -1
      : anchor === null
        ? content.indexOf(chained!)
        : content.findIndex(node => blockIdOf(node) === anchor)
    if (!appends && at === -1) throw new UnknownBlockError(anchor!)
    if (anchor !== null && content.findIndex((node, i) => i > at && blockIdOf(node) === anchor) !== -1) {
      throw new DuplicatedBlockError(anchor)
    }

    const blocks = parsed[index]?.content ?? []
    const replacement = 'id' in op ? keepId(blocks, op.id) : blocks
    // An anchorless op lands where `after` would, on the block it chains from.
    const insertAt = 'before' in op ? at : at + 1
    content = 'id' in op
      ? [...content.slice(0, at), ...replacement, ...content.slice(at + 1)]
      : [...content.slice(0, insertAt), ...replacement, ...content.slice(insertAt)]

    placed.push(replacement)
    chained = replacement.at(-1)
  })

  const next = { ...json, content }
  const minted = authored ? mintAuthoredIds(before, next).json : next
  const written = ProseNode.fromJSON(editorSchema, minted)
  updateYFragment(doc, fragment, written, meta)

  // The mint maps the top level one-to-one, so a node's position carries over.
  // A block a later op replaced is no longer there; that op reports what
  // stands in its place.
  const mintedContent = minted.content ?? []
  const position = new Map(content.map((node, index) => [node, index]))
  const ids = placed.map(nodes => nodes.flatMap((node) => {
    const index = position.get(node)
    const id = index === undefined ? null : blockIdOf(mintedContent[index] ?? {})
    return id === null ? [] : [id]
  }))
  return { written, placed: ids }
}

/**
 * Block id → version for the blocks `placed` names.
 *
 * A block the body exposes no version for is one no op can `expect`; the map
 * answers only what a retry can use.
 *
 * @param segments
 *   The block segments of the document just written ({@link segmentsOf}).
 * @param placed
 *   The ids {@link applyBlockOps} placed.
 */
export function placedVersions(segments: Map<string, string>, placed: string[]): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const id of placed) {
    const markdown = segments.get(id)
    if (markdown !== undefined) versions[id] = blockVersion(markdown)
  }
  return versions
}

/**
 * Block id → its markdown as stored, and whether text of the op that wrote it
 * is not in it ({@link textChanged}), for the blocks `placed` names.
 *
 * An op's blocks are compared together: its markdown may make several.
 *
 * @param ops
 *   The ops written.
 * @param segments
 *   The block segments of the document just written ({@link segmentsOf}).
 * @param placed
 *   Per op, the ids {@link applyBlockOps} placed.
 */
export async function writtenBlocks(
  ops: BlockOp[],
  segments: Map<string, string>,
  placed: string[][],
): Promise<Record<string, WrittenBlock>> {
  const written: Record<string, WrittenBlock> = {}
  for (const [index, ids] of placed.entries()) {
    const stored = ids.flatMap(id => segments.has(id) ? [[id, segments.get(id)!] as const] : [])
    if (stored.length === 0) continue
    const changed = await textChanged(ops[index]!.markdown, stored.map(([, markdown]) => markdown).join('\n\n'))
    for (const [id, markdown] of stored) {
      written[id] = { stored: markdown, textChanged: changed }
    }
  }
  return written
}

/**
 * The block segments of a written document, segmented as the read side and
 * {@link refuseStaleBlocks} segment it.
 */
export function segmentsOf(written: ProseNode): Promise<Map<string, string>> {
  return blockSegmentsOfDoc(written.toJSON() as ProseMirrorJSON)
}

/**
 * The blocks replace ops named whose version after the write is the one they
 * held before it.
 *
 * A replace whose markdown makes more than one block added a block, so it is
 * never unchanged.
 *
 * @param ops
 *   The ops written.
 * @param parsed
 *   Each op's markdown, parsed.
 * @param before
 *   The block segments the write found.
 * @param after
 *   Block id → version after the write ({@link placedVersions}).
 */
function unchangedBlocks(
  ops: BlockOp[],
  parsed: JSONContent[],
  before: Map<string, string> | null,
  after: Record<string, string>,
): string[] {
  const ids = ops.flatMap((op, index) => 'id' in op && parsed[index]?.content?.length === 1 ? [op.id] : [])
  return [...new Set(ids)].filter((id) => {
    const markdown = before?.get(id)
    return markdown !== undefined && after[id] === blockVersion(markdown)
  })
}

/**
 * The blocks replace ops named that the document no longer holds: replaced by
 * empty markdown.
 *
 * @param ops
 *   The ops written.
 * @param before
 *   The block segments the write found.
 * @param after
 *   The block segments after the write.
 */
function removedBlocks(ops: BlockOp[], before: Map<string, string> | null, after: Map<string, string>): string[] {
  const ids = ops.flatMap(op => 'id' in op ? [op.id] : [])
  return [...new Set(ids)].filter(id => before?.has(id) && !after.has(id))
}

/**
 * One block-level write, naming the block it acts on.
 *
 * The agent's editing granularity, and the reason it has one: a whole-document
 * write says "the page is now this", which is a claim about every block in
 * it — including the ones a human is editing in the same session and the ones
 * a reviewer already signed off. A block op says only what it means.
 *
 * `expect` is the block's version as the caller last read it — see
 * {@link refuseStaleBlocks}.
 */
export type BlockOp = { expect?: string } & (
  /** Replace the block carrying this id with `markdown`. */
  | { id: string, markdown: string }
  /** Insert `markdown` immediately after the block carrying this id. */
  | { after: string, markdown: string }
  /** Insert `markdown` immediately before the block carrying this id. */
  | { before: string, markdown: string }
  /**
   * Insert `markdown` after whatever the op before it put in — how a caller
   * writes several new blocks in a row without knowing the id of a block it
   * has not created yet. As the first op, it fills a document that holds no
   * blocks.
   */
  | { markdown: string }
)

/** An untrusted value read as a block-op list, or the fault disqualifying it. */
export type BlockOpList = { ops: BlockOp[] } | { fault: string }

/**
 * Reads an untrusted value as a list of block ops.
 *
 * A fault names the op it is about by index. A caller sending five ops learns
 * nothing from "the list is malformed" — it has to bisect its own request to
 * find out which one the server would not take.
 */
export function readBlockOpList(value: unknown): BlockOpList {
  if (!Array.isArray(value)) return { fault: '"blocks" must be a list of block ops.' }

  for (const [index, op] of value.entries()) {
    const at = `blocks[${index}]`
    if (!op || typeof op !== 'object') return { fault: `${at} must be an object.` }

    const fields = op as Record<string, unknown>
    if (typeof fields.markdown !== 'string') return { fault: `${at} needs a "markdown" string.` }
    if (!['undefined', 'string'].includes(typeof fields.expect)) {
      return { fault: `${at}.expect must be a version string.` }
    }

    const anchors = ['id', 'after', 'before'].filter(key => typeof fields[key] === 'string')
    if (anchors.length > 1) {
      return { fault: `${at} names ${anchors.join(' and ')} — an op has one anchor.` }
    }
    // Whether an anchorless first op is allowed depends on the document, so
    // that refusal is applyBlockOps'.
    if (anchors.length === 0 && fields.expect !== undefined) {
      return {
        fault: index === 0
          ? `${at} names no block to expect a version for.`
          : `${at} chains after blocks[${index - 1}], so it names no block to expect a version for.`,
      }
    }
  }

  return { ops: value as BlockOp[] }
}

/** The block id an op is anchored to, or null when it chains after the last one. */
export function blockOpAnchor(op: BlockOp): string | null {
  if ('id' in op) return op.id
  if ('after' in op) return op.after
  if ('before' in op) return op.before
  return null
}

/** Raised when a block op names a block the document does not hold. */
export class UnknownBlockError extends Error {
  constructor(public readonly blockId: string) {
    super(`No block "${blockId}" in this page.`)
  }
}

/** Raised when a block op names an id more than one block in the page wears. */
export class DuplicatedBlockError extends Error {
  constructor(public readonly blockId: string) {
    super(`Block "${blockId}" is worn by more than one block in the live session, so it names neither. Nothing was written.`)
    this.name = 'DuplicatedBlockError'
  }
}

/** Raised when the first op names no block and the document holds some. */
export class UnanchoredBlockError extends Error {
  constructor(public readonly index: number) {
    super(`blocks[${index}] needs one of id / after / before — no op precedes it to chain after.`)
    this.name = 'UnanchoredBlockError'
  }
}

/** Raised when an anchorless op chains after an op that wrote no block. */
export class UnchainedBlockError extends Error {
  constructor(public readonly index: number) {
    super(`blocks[${index}] chains after blocks[${index - 1}], which wrote no block to follow.`)
    this.name = 'UnchainedBlockError'
  }
}

/** One op refused because the block moved under it. */
export interface BlockConflict {
  /** Which op was refused, by its index in the request's list. */
  index: number
  /** The block it named. */
  id: string
  /** The version the op expected. */
  expected: string
  /** What the block holds now — send this back as `expect` to retry. */
  version: string
  /** The block's current canonical markdown, to re-apply the edit against. */
  markdown: string
}

/** Raised when at least one op expected a version the block no longer holds. */
export class StaleBlockError extends Error {
  constructor(public readonly conflicts: BlockConflict[]) {
    super(
      `${conflicts.length} block(s) changed since you read them — nothing was `
      + 'written. Re-apply each refused op to the markdown reported for it and '
      + 'send the reported version as "expect".',
    )
    this.name = 'StaleBlockError'
  }
}

/**
 * Refuses the whole call when any op expects a version its block no longer
 * holds — compare-and-swap over block content.
 *
 * `segments` is the document's block segmentation as the write will find it:
 * the caller snapshots it before the transaction and writes only if the
 * document has not moved since.
 *
 * All-or-nothing, like {@link applyBlockOps}: a half-applied set of block edits
 * is worse than a refused one. Which ops were stale is still reported per
 * index, each carrying the block's current markdown and version, so the retry
 * needs no second read.
 *
 * An op with no `expect` is not checked — the field is optional for wire
 * compatibility.
 *
 * @throws {StaleBlockError}
 * @throws {UnknownBlockError}
 *   When an op with an `expect` names a block that carries no version. Such a
 *   block is not one the page exposes — `getPageForEditing`'s `versions`
 *   map is the
 *   index an op addresses through — so nothing the caller read can match, and
 *   passing it through would be a write nobody checked.
 */
export function refuseStaleBlocks(segments: Map<string, string>, ops: BlockOp[]): void {
  const conflicts: BlockConflict[] = []
  ops.forEach((op, index) => {
    const expected = op.expect
    if (!expected) return
    const id = blockOpAnchor(op)
    // An anchorless op carries no `expect` — readBlockOpList refuses one.
    if (id === null) return
    const markdown = segments.get(id)
    if (markdown === undefined) throw new UnknownBlockError(id)
    const version = blockVersion(markdown)
    if (version !== expected) conflicts.push({ index, id, expected, version, markdown })
  })

  if (conflicts.length > 0) throw new StaleBlockError(conflicts)
}

const DOCUMENT_MOVED = 'The page kept changing while this write was checked against it. Send it again.'

/** Snapshots the stale check takes before it gives up on a busy document. */
const SNAPSHOT_TRIES = 3

/**
 * Runs `write` with the block segments as the write finds them, or with `null`
 * when no op expects a version or replaces a block. {@link refuseStaleBlocks}
 * checks against them, and a replaced block is compared with them.
 *
 * Rendering them is awaited, so a peer's edit may land meanwhile. `write` runs
 * in the same synchronous continuation as the check that the body fragment did
 * not change during the render — nothing can land between check and write.
 * A changed fragment means a fresh snapshot.
 *
 * @throws a 409 when the fragment changed on every try.
 */
async function writeOnUnmoved<T>(
  doc: Y.Doc,
  ops: BlockOp[],
  write: (segments: Map<string, string> | null) => T,
): Promise<T> {
  if (!ops.some(op => op.expect || 'id' in op)) return write(null)
  const fragment = doc.getXmlFragment('default')
  for (let attempt = 0; attempt < SNAPSHOT_TRIES; attempt++) {
    let fragmentChanged = false
    /** Notes that the body fragment changed while the snapshot was rendering. */
    const noteFragmentChanged = () => { fragmentChanged = true }
    fragment.observeDeep(noteFragmentChanged)
    try {
      const { doc: current } = initProseMirrorDoc(fragment, editorSchema)
      const segments = await blockSegmentsOfDoc(current.toJSON() as ProseMirrorJSON)
      if (!fragmentChanged) return write(segments)
    }
    finally {
      fragment.unobserveDeep(noteFragmentChanged)
    }
  }
  throw createError({ statusCode: 409, statusMessage: DOCUMENT_MOVED })
}

/**
 * One message an agent says about a block: a reply when it names a thread, a
 * new thread when it does not, and optionally the resolve of a thread it opened.
 *
 * A conversation is not content — it rides the document's own `comments` map
 * (ADR 0006) — but it is written through the same session for the same reason
 * an edit is: the human with the page open sees it arrive, and the next
 * checkpoint files it beside the page.
 */
export interface CommentOp {
  blockId: string
  /** The thread to reply into; absent opens one on the block. */
  threadId?: string
  /** What to say; optional only when resolving. */
  text?: string
  /** The passage a new thread is about; absent for the whole block. */
  quote?: string
  /** Which occurrence of `quote` in the block, 1-based. */
  occurrence?: number
  /** Marks the named thread resolved, after the message. */
  resolve?: boolean
}

/**
 * Writes one message into a block's conversation, under the actor's identity.
 *
 * - The block and, when named, the thread must exist: the map's coherence
 *   sweep drops a message at a coordinate nobody can reach.
 * - A new thread is anchored on `quote` in the block's text, or on the whole
 *   block, as a person's thread is.
 * - Only a thread the same agent opened may be resolved; people resolve their
 *   own threads.
 *
 * @throws {UnknownBlockError}
 * @throws {UnknownThreadError}
 * @throws {CommentRefusedError}
 */
export function applyComment(doc: Y.Doc, actor: AgentActor, op: CommentOp): { threadId: string, msgId?: string, resolved?: true } {
  const { doc: current } = initProseMirrorDoc(doc.getXmlFragment('default'), editorSchema)
  const blocks = (current.toJSON() as JSONContent).content ?? []
  const index = blocks.findIndex(node => blockIdOf(node) === op.blockId && isIdBearing(node))
  if (index === -1) {
    throw new UnknownBlockError(op.blockId)
  }
  const thread = op.threadId === undefined
    ? undefined
    : readThreads(doc).find(candidate => candidate.blockId === op.blockId && candidate.threadId === op.threadId)
  if (op.threadId !== undefined && !thread) {
    throw new UnknownThreadError(op.blockId, op.threadId)
  }
  if (op.resolve && thread && !thread.messages.some(message => message.anchor)) {
    throw new CommentRefusedError(`Thread "${op.threadId}" marks no text (its block has none, or its opening message is gone), `
      + 'so who opened it cannot be told and it is not yours to resolve. Say what you changed in the thread and leave it open.')
  }
  if (op.resolve && !(thread && isOpenedBy(thread, actor))) {
    throw new CommentRefusedError(`Thread "${op.threadId}" was not opened by you, so it is not yours to resolve: `
      + 'whoever opened it decides when it is settled. Say what you changed in the thread and leave it open.')
  }
  if (thread && op.quote !== undefined) {
    throw new CommentRefusedError('A reply speaks about its thread\'s passage: "quote" is only for a new thread.')
  }
  const text = current.child(index).textContent
  let anchor: CommentAnchor | null = blockAnchor({ text })
  if (op.quote !== undefined) {
    anchor = quoteAnchor(text, op.quote, op.occurrence ?? 1)
    if (!anchor) {
      const which = op.occurrence && op.occurrence > 1 ? ` ${op.occurrence} times` : ''
      throw new CommentRefusedError(`Block "${op.blockId}" does not contain the quote${which}; nothing was written. `
        + 'Quote the text as it reads, without markdown syntax, from a fresh getPageForEditing.')
    }
  }

  const threadId = op.threadId ?? mintCommentId('c')
  const said = { uid: actor.uid, name: actor.name, via: actor.via }
  const at = Date.now()
  let msgId: string | undefined
  if (op.text) {
    msgId = mintCommentId('m')
    const message: CommentMessage = { ...said, at, text: op.text }
    if (!thread && anchor) {
      message.anchor = anchor
    }
    recordCommentMessage(doc, op.blockId, threadId, msgId, message)
  }
  if (op.resolve) {
    // A tick later, so the thread reads as resolved after the message.
    recordCommentMessage(doc, op.blockId, threadId, mintCommentId('m'), { ...said, at: at + 1, resolved: true })
  }
  return { threadId, ...(msgId ? { msgId } : {}), ...(op.resolve ? { resolved: true as const } : {}) }
}

/**
 * Whether this agent opened the thread: same account and agent label on the
 * message carrying the anchor.
 *
 * - Only the opening message carries an anchor.
 * - No anchored message (opener deleted, empty block) means nobody's.
 */
function isOpenedBy(thread: CommentThread, actor: AgentActor): boolean {
  const anchored = thread.messages.filter(message => message.anchor)
  if (!actor.via || anchored.length === 0) {
    return false
  }
  return anchored.every(message => message.uid === actor.uid && message.via === actor.via)
}

/** Raised when a thread names a block it is not on. */
export class UnknownThreadError extends Error {
  constructor(public readonly blockId: string, public readonly threadId: string) {
    super(`No thread "${threadId}" on block "${blockId}".`)
    this.name = 'UnknownThreadError'
  }
}

/** Raised when a comment op cannot be written as asked; nothing was written. */
export class CommentRefusedError extends Error {
  /**
   * @param message Why the op was refused, phrased for the agent.
   */
  constructor(message: string) {
    super(message)
    this.name = 'CommentRefusedError'
  }
}

/** Raised when a write names a file that its list will not hold. */
export class UnlistedFileError extends Error {
  constructor(public readonly key: PageFileKey, public readonly uuid: string) {
    super(`File "${uuid}" is not on the page's ${key}, so it has no name there. Nothing was written.`)
    this.name = 'UnlistedFileError'
  }
}

/**
 * Refuses the whole call when it names a file that is not on its list once
 * the call's own adds and removes are applied.
 *
 * @throws {UnlistedFileError}
 */
export function refuseUnlistedFileNames(doc: Y.Doc, files: Partial<Record<PageFileKey, PageFileChange>>): void {
  const lists = liveFileLists(doc)
  for (const [key, change] of Object.entries(files) as Array<[PageFileKey, PageFileChange]>) {
    const listed = new Set([...lists[key], ...change.add ?? []])
    for (const uuid of change.remove ?? []) listed.delete(uuid)
    const unlisted = Object.keys(change.names ?? {}).find(uuid => !listed.has(uuid))
    if (unlisted) throw new UnlistedFileError(key, unlisted)
  }
}

/**
 * Takes the files of `foreign` that the page does not hold off the adds, with
 * their names: only own uploads may be added to a page. The page holds a file
 * on its live lists or in the last checkpoint's.
 */
export function withholdForeignFiles(
  doc: Y.Doc,
  files: Partial<Record<PageFileKey, PageFileChange>>,
  foreign: string[],
): { files: Partial<Record<PageFileKey, PageFileChange>>, notAccepted: NotAcceptedFile[] } {
  const baseline = filesBaseline(doc)
  const live = liveFileLists(doc)
  const held = new Set(PAGE_FILE_KEYS.flatMap(key => [...live[key], ...baseline?.[key] ?? []]))
  const withheld = new Set(foreign.filter(uuid => !held.has(uuid)))
  const notAccepted: NotAcceptedFile[] = []
  const kept: Partial<Record<PageFileKey, PageFileChange>> = {}
  for (const [key, change] of Object.entries(files) as Array<[PageFileKey, PageFileChange]>) {
    for (const uuid of change.add ?? []) {
      if (withheld.has(uuid)) notAccepted.push({ list: key, file: uuid })
    }
    const keptChange: PageFileChange = { ...change }
    if (change.add) {
      keptChange.add = change.add.filter(uuid => !withheld.has(uuid))
    }
    if (change.names) {
      const keptNames = Object.entries(change.names).filter(([uuid]) => !withheld.has(uuid))
      keptChange.names = Object.fromEntries(keptNames)
    }
    kept[key] = keptChange
  }
  return { files: kept, notAccepted }
}

/** What an agent asks a session to apply. Every lane is optional. */
export interface AgentOps {
  /** Frontmatter keys (plus `title`) → new values. */
  fields?: FieldValues
  /** Files to add to and take off the page's file lists, by field (ADR 0020). */
  files?: Partial<Record<PageFileKey, PageFileChange>>
  /** Block-level writes, applied in order. */
  blocks?: BlockOp[]
  /** One message on a block's conversation. */
  comment?: CommentOp
}

/** The written fields, adjusted to the document's current and last saved ones. */
export type FieldsKeeper = (written: FieldValues, current: FieldValues, baseline: FieldValues) => FieldValues

/** A block as a write stored it. */
export interface WrittenBlock {
  /** Its markdown, `{#b-…}` id included, as a read serves it. */
  stored: string
  /** Whether text the op sent is not in it. */
  textChanged: boolean
}

/**
 * A caret at the end of block `id`: after its deepest last text or inline atom.
 *
 * @return
 *   Null when the document holds no top-level block `id`.
 */
function blockEndCursor(doc: Y.Doc, id: string): PeerCursor | null {
  const block = doc.getXmlFragment('default').toArray()
    .find(node => node instanceof Y.XmlElement && node.getAttribute('id') === id)
  if (!(block instanceof Y.XmlElement)) return null
  let type: Y.XmlElement | Y.XmlText = block
  while (type instanceof Y.XmlElement) {
    const last = type.get(type.length - 1)
    if (!(last instanceof Y.XmlElement) && !(last instanceof Y.XmlText)) break
    // An inline atom (image, hard break) holds no position: stay after it.
    if (last instanceof Y.XmlElement && last.length === 0) break
    type = last
  }
  const end = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(type, type.length, -1))
  return { anchor: end, head: end }
}

/** Raised when a caret names a quote its block does not hold. */
export class CaretRefusedError extends Error {
  /**
   * @param message Why the caret was refused, phrased for the agent.
   */
  constructor(message: string) {
    super(message)
    this.name = 'CaretRefusedError'
  }
}

/**
 * A caret on block `id`: at its end, or as a selection over the
 * `occurrence`-th place `quote` occurs in its text.
 *
 * @throws {UnknownBlockError}
 *   When the document holds no top-level block `id`.
 * @throws {CaretRefusedError}
 *   When the block's text does not hold the quote that often.
 */
export function placedCursor(doc: Y.Doc, id: string, quote?: string, occurrence = 1): PeerCursor {
  const end = blockEndCursor(doc, id)
  if (!end) throw new UnknownBlockError(id)
  if (quote === undefined) return end
  const fragment = doc.getXmlFragment('default')
  const { doc: pm, mapping } = initProseMirrorDoc(fragment, editorSchema)
  let blockPos = -1
  pm.forEach((node, offset) => {
    if (blockPos === -1 && blockIdOf(node) === id) blockPos = offset
  })
  const block = pm.nodeAt(blockPos)!
  const anchor = quoteAnchor(block.textContent, quote, occurrence)
  if (!anchor) {
    const which = occurrence > 1 ? ` ${occurrence} times` : ''
    throw new CaretRefusedError(`Block "${id}" does not contain the quote${which}; no caret was placed. `
      + 'Quote the text as it reads, without markdown syntax, from a fresh getPageForEditing.')
  }
  const toRelative = (contentOffset: number) =>
    Y.relativePositionToJSON(absolutePositionToRelativePosition(blockPos + 1 + contentOffset, fragment, mapping))
  return {
    anchor: toRelative(contentOffsetOf(block, anchor.from, 1)),
    head: toRelative(contentOffsetOf(block, anchor.to, -1)),
  }
}

/** What an agent session did. */
export interface AgentOpsResult {
  /** Field keys whose value the session actually changed. */
  fields: string[]
  /**
   * Every block the ops wrote → the version it holds after the write, an
   * insertion under the id minted for it. Send one straight back as the next
   * op's `expect`.
   */
  blocks: Record<string, string>
  /**
   * Every block the ops wrote → its markdown as stored, and whether text of
   * the op that wrote it is not in it.
   */
  written: Record<string, WrittenBlock>
  /** Blocks a replace op named that hold the same markdown as before it. Not in `blocks`. */
  unchanged: string[]
  /** Blocks a replace op with empty markdown removed. */
  removed: string[]
  /** The thread the message landed in, the message's own id, and whether the thread was resolved. */
  comment?: { threadId: string, msgId?: string, resolved?: true }
  /** Added files the writer did not upload and the page does not hold: not added. */
  notAccepted?: NotAcceptedFile[]
}

/** An added file the session did not add. */
export interface NotAcceptedFile {
  list: PageFileKey
  file: string
}

/**
 * Validates ops against the exposure contract before a single one is written.
 *
 * The contract (`GET /openkb/schema`) is the only addressable surface: a key
 * it does not carry cannot be mapped to a Drupal field, so accepting it would
 * mean guessing `field_<key>` — writing the wrong field, or silently dropping
 * the value at commit time. Cardinality is checked here too, because a scalar
 * where an array belongs survives in the Y.Map and only fails much later, at
 * the PATCH, with a message pointing at the wrong actor.
 *
 * Returns per-key messages, keyed as the commit pipeline keys them, or an
 * empty object when the ops are addressable.
 */
export function validateFieldOps(specs: FieldSpec[], values: FieldValues): Record<string, string[]> {
  const specByKey = new Map(specs.map(spec => [spec.key, spec]))
  const errors: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(values)) {
    if (key === TITLE_KEY) {
      if (typeof value !== 'string') {
        (errors[key] ??= []).push('The title must be a string.')
      }
      continue
    }
    const spec = specByKey.get(key)
    if (!spec) {
      (errors[key] ??= []).push(`No exposed field for frontmatter key "${key}".`)
      continue
    }
    if (spec.multiple && value !== null && !Array.isArray(value)) {
      (errors[key] ??= []).push(`"${key}" is a multi-value field and takes an array.`)
    }
    if (!spec.multiple && Array.isArray(value)) {
      (errors[key] ??= []).push(`"${key}" is a single-value field and takes one value.`)
    }
    const outside = spec.allowed ? notAllowed(spec.allowed, value) : []
    if (outside.length > 0) {
      (errors[key] ??= []).push(`"${key}" takes one of: ${spec.allowed!.join(', ')}. Not allowed: ${outside.join(', ')}.`)
    }
  }
  return errors
}

/** The values of a list field outside its allowed values, as strings. */
function notAllowed(allowed: string[], value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  return values
    .filter(item => item !== null && !allowed.includes(item as string))
    .map(item => JSON.stringify(item))
}

/** Hocuspocus surface an agent session needs — narrowed for testability. */
export type AgentPeerHost = Pick<Hocuspocus, 'openDirectConnection' | 'documents'>

/**
 * An open agent session: the peer is in the room until {@link leave}.
 *
 * It stays there between tool calls — the registry in
 * server/utils/agent-sessions.ts owns how long, and calls {@link leave}.
 */
export interface AgentSession {
  /** `node:<nid>`. */
  documentName: string
  /** Whether the room was already live, or this session started it headless. */
  entry: 'joined' | 'started'
  /** Live document, for callers that need to read state back. */
  doc: AwareDoc
  /** Awareness client id the bot presence is published under. */
  clientId: number
  /** The identity its writes and messages carry. */
  actor: AgentActor
  /** Browser peers currently connected (the agent itself is not one). */
  humanPeers: () => number
  /**
   * Apply ops in one tagged transaction; a 409 once the session has left.
   * - `foreignFiles`: added files the writer does not own, see {@link withholdForeignFiles}.
   * - `keepFields`: adjusts the written fields to the document's current ones, in the transaction.
   */
  apply: (ops: AgentOps, foreignFiles?: string[], keepFields?: FieldsKeeper) => Promise<AgentOpsResult>
  /** Shows the caret at `cursor` for {@link CARET_HOLD_MS}; a 409 once the session has left. */
  placeCaret: (cursor: PeerCursor) => void
  /** Withdraw presence and close the direct connection. */
  leave: () => Promise<void>
}

/**
 * Browser peers attached to a document.
 *
 * Websocket connections only: `getConnectionsCount()` would also count direct
 * connections — an agent session's own included — and every caller needs "is a
 * human watching", not "is anyone attached".
 */
export function humanPeersOf(doc: AwareDoc | undefined): number {
  return (doc as (AwareDoc & { getConnections?: () => unknown[] }) | undefined)
    ?.getConnections?.().length ?? 0
}

export interface OpenAgentSessionOptions {
  /** Awareness refresh cadence; tests pass a stub to avoid real timers. */
  refreshMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>
  clearTimer?: (handle: ReturnType<typeof setInterval>) => void
  /** Injectable clock for the provenance record. */
  now?: () => number
}

/**
 * Joins (or headlessly starts) a document's session as `actor`.
 *
 * `openDirectConnection` reuses the loaded document when one is live and
 * otherwise creates it — which runs the plugin's `onLoadDocument`, so a
 * headless start seeds from Drupal exactly like a human's first connect. The
 * two cases differ only in what we report; nothing downstream branches on it.
 */
export async function openAgentSession(
  host: AgentPeerHost,
  nid: number,
  actor: AgentActor,
  options: OpenAgentSessionOptions = {},
): Promise<AgentSession> {
  const documentName = `node:${nid}`
  const entry = host.documents.has(documentName) ? 'joined' : 'started'
  const user = agentAwarenessUser(actor)
  const label = agentLabel(actor)

  const connection = await host.openDirectConnection(documentName, { user })
  const document = connection.document as unknown as AwareDoc
  const clientId = newClientId()
  const origin: AgentOrigin = { agent: true, label, clientId, seat: seatOf(actor) }

  const carrier = presenceCarrier(clientId)
  // Mutable so the refresh timer republishes the CURRENT state, caret included.
  let state: AgentPeerState = { user }
  const publish = () => publishAwareness(document, carrier, clientId, state, origin)
  publish()
  const setTimer = options.setTimer ?? ((fn, ms) => setInterval(fn, ms))
  const clearTimer = options.clearTimer ?? (handle => clearInterval(handle))
  const refresh = setTimer(publish, options.refreshMs ?? PRESENCE_REFRESH_MS)

  let left = false
  let caretHold: ReturnType<typeof setInterval> | undefined
  /** Withdraws the caret; presence stays. */
  const removeCaret = () => {
    if (caretHold !== undefined) clearTimer(caretHold)
    if (left) return
    state = { user }
    publish()
  }
  /** Shows the caret at `cursor` and restarts its hold. */
  const showCaret = (cursor: PeerCursor) => {
    if (caretHold !== undefined) clearTimer(caretHold)
    state = { user, cursor }
    publish()
    caretHold = setTimer(removeCaret, CARET_HOLD_MS)
  }

  const humanPeers = () => humanPeersOf(connection.document as unknown as AwareDoc)

  return {
    documentName,
    entry,
    doc: document,
    clientId,
    actor,
    humanPeers,

    /**
     * Writes `ops` into the document as this peer and shows its caret at the end of the last op's block.
     *
     * One transaction on the document itself, tagged with {@link AgentOrigin},
     * so observers see the agent as the write's origin.
     *
     * @throws {StaleBlockError}
     *   When a block moved since the version an op expects. Nothing is written.
     */
    async apply(ops: AgentOps, foreignFiles: string[] = [], keepFields?: FieldsKeeper): Promise<AgentOpsResult> {
      const parsed = await Promise.all((ops.blocks ?? []).map(op => parseMarkdownToJson(op.markdown)))
      const result: AgentOpsResult = { fields: [], blocks: {}, written: {}, unchanged: [], removed: [] }
      const { written, before } = await writeOnUnmoved(document, ops.blocks ?? [], (segments) => {
        // A session that left is detached from the document: its ops would reach
        // nothing while the caller is told the write landed.
        if (left) throw createError({ statusCode: 409, statusMessage: SESSION_CLOSED })
        let written: { written: ProseNode, placed: string[][] } | undefined
        Y.transact(document, () => {
          // Before anything in this transaction is written: a stale write must
          // leave the document exactly as it found it, fields included.
          if (segments) refuseStaleBlocks(segments, ops.blocks ?? [])
          const noFiles = { files: {}, notAccepted: [] }
          const files = ops.files ? withholdForeignFiles(document, ops.files, foreignFiles) : noFiles
          if (files.notAccepted.length > 0) {
            result.notAccepted = files.notAccepted
          }
          refuseUnlistedFileNames(document, files.files)
          const embedded = embeddedFiles(document)
          if (ops.fields) {
            const current = document.getMap('fields').toJSON() as FieldValues
            const baseline = fieldsBaseline(document) ?? current
            result.fields = applyFieldValues(document, keepFields ? keepFields(ops.fields, current, baseline) : ops.fields)
          }
          for (const [key, change] of Object.entries(files.files) as Array<[PageFileKey, PageFileChange]>) {
            if (changePageFiles(document, key, change)) result.fields.push(key)
          }
          if (ops.blocks?.length) {
            written = applyBlockOps(document, ops.blocks, parsed, true)
          }
          // A file the write newly shows as `::embed` leaves the read page's list, as in the editor.
          for (const uuid of embeddedFiles(document)) {
            if (!embedded.has(uuid)) setFileHidden(document, uuid, true)
          }
          if (ops.comment) result.comment = applyComment(document, actor, ops.comment)
        }, origin)
        return { written, before: segments }
      })
      if (written) {
        const after = await segmentsOf(written.written)
        result.blocks = placedVersions(after, written.placed.flat())
        result.written = await writtenBlocks(ops.blocks ?? [], after, written.placed)
        result.unchanged = unchangedBlocks(ops.blocks ?? [], parsed, before, result.blocks)
        result.removed = removedBlocks(ops.blocks ?? [], before, after)
        for (const id of result.unchanged) {
          delete result.blocks[id]
          delete result.written[id]
        }
      }
      // Only a write that changed a block moves the caret, to the last op's block.
      const changedBlocks = Object.keys(result.blocks)
      if (left || changedBlocks.length === 0) return result
      const cursor = blockEndCursor(document, changedBlocks.at(-1)!)
      if (cursor) showCaret(cursor)
      return result
    },

    placeCaret(cursor: PeerCursor): void {
      if (left) throw createError({ statusCode: 409, statusMessage: SESSION_CLOSED })
      showCaret(cursor)
    },

    async leave(): Promise<void> {
      if (left) return
      left = true
      clearTimer(refresh)
      if (caretHold !== undefined) clearTimer(caretHold)
      // Withdraw presence before the connection goes: peers see the bot leave
      // rather than a state that lingers until the outdated-timeout.
      removeAwarenessStates(document.awareness, [clientId], origin)
      carrier.destroy()
      await connection.disconnect()
    },
  }
}
