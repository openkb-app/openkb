import type * as Y from 'yjs'
import type { JSONContent } from '@tiptap/core'
import { listBlockComponentDeclarations } from '#shared/utils/comark-components'

/**
 * The page seen as the blocks it is made of — one model, both sides.
 *
 * A page is a sequence of top-level blocks, each carrying a stable id, and
 * a sidecar (`field_kb_block_meta`) holding what is known about each: who wrote
 * it, and what review it still owes. This module is that model for the
 * frontend — the id codec, the sidecar shapes, the read-time projections, and
 * the Y.Doc layer the live session keeps it in.
 *
 * Drupal mirrors the same key names in `\Drupal\openkb_workflow\BlockReview`.
 * The two never share code — one side speaks ProseMirror and the other reads
 * raw markdown segments — but they read and write the same stored JSON, so the
 * names are the contract. The stored format is
 * `openkb/openkb_workflow/schema/block-meta.schema.json`: ids only, names are
 * resolved when read ({@link ActorNames}).
 *
 * ## Who writes it
 *
 * Nobody here. Every value in the sidecar is a fact a server witnessed: a
 * contributor entry comes from diffing what a request actually changed, an
 * approval from the account the collaboration server authenticated. The
 * field is write-dead to clients on every path. What this module does on the
 * client is *read* — project the sidecar into chips, bylines and blocker
 * lists.
 *
 * ## The review steps
 *
 * Two, and they answer different questions. `peer` asks whether somebody other
 * than the author has read the change; `agent` asks whether a human has read
 * what a machine wrote. A `pending:<step>` key present IS the flag — there is
 * nothing to derive, no fingerprint to compare, and content moving under a
 * sign-off is not something anybody has to notice after the fact, because the
 * write that moved it re-stamped the flag.
 */

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

/**
 * Who an edit is attributed to. `agent: null` is a direct human edit; a
 * non-null `agent` is the UUID of the agent client the owner acted through.
 */
export interface Actor {
  uid: number | null
  agent: string | null
}

/** One contributor of a block. Membership, not volume (ADR 0002). */
export interface Contributor extends Actor {
  /** Server time of this actor's last contribution to the block. */
  lastEdit: number
}

/**
 * The current names of the accounts and agent clients a sidecar names — what
 * Drupal ships beside the stored JSON (`openkb_block_meta` CE formatter).
 */
export interface ActorNames {
  /** Account id => display name. */
  users: Record<string, string>
  /** Agent client UUID => label. */
  agents: Record<string, string>
}

/** No names known: every account reads "Unknown". */
export const NO_ACTOR_NAMES: ActorNames = Object.freeze({ users: {}, agents: {} })

/** A contributor with its current names, as a read surface shows it. */
export interface NamedContributor extends Contributor {
  /** The account's display name; null for an account that is gone. */
  name: string | null
  /** The agent client's label; null for a direct edit or a client that is gone. */
  via: string | null
}

/** A sign-off with the signer's current name. */
export interface NamedApproval extends Approval {
  name: string | null
}

/** True when two entries are the same acting identity. */
export function isSameActor(a: Actor, b: Actor): boolean {
  return (a.uid ?? null) === (b.uid ?? null) && (a.agent ?? null) === (b.agent ?? null)
}

/**
 * The stable string identity of `{uid, agent}` — the key one contributor's
 * entry is held under, both in the Y.Doc and in the canonical serialization.
 * JSON so that no value can forge another actor's key by containing the
 * separator.
 */
export function contributorKey(actor: Actor): string {
  return JSON.stringify([actor.uid ?? null, actor.agent ?? null])
}


// ---------------------------------------------------------------------------
// Review steps
// ---------------------------------------------------------------------------

/** The two review steps a block can owe. */
export type ReviewStep = 'peer' | 'agent'

/**
 * Both steps, in the order every ordered surface names them.
 *
 * Agent first because that is the order a block is reviewed in: a human reads
 * what the agent wrote and clears that step, and the block then stands as that
 * human's writing, still owing an independent peer.
 */
export const REVIEW_STEPS: readonly ReviewStep[] = ['agent', 'peer']

/** How much of a page is agent text no person reviewed: some, every or no body block. */
export type AgentTextState = 'mixed' | 'all' | 'none'

/** Drupal's verdict on a page's unreviewed agent text (`BlockReview::agentText()`). */
export interface AgentText {
  state: AgentTextState
  /** The unreviewed body block ids, in body order. */
  blocks: string[]
}

/** The verdict off the sidecar's CE prop; `none` without one (an empty field ships no prop). */
export function ceAgentText(raw: unknown): AgentText {
  return (raw as { agentText?: AgentText } | null | undefined)?.agentText ?? { state: 'none', blocks: [] }
}

/** A recorded sign-off: who, when, and which revision they were looking at. */
export interface Approval {
  uid: number | null
  /** Server time of the sign-off, in seconds — Drupal's request time. */
  at: number
  /** The revision id the sign-off was given against. */
  vid: number
  /**
   * The four-eyes baseline this sign-off settled — the accounts whose writing
   * it covered.
   *
   * Kept because a settled step can be re-opened over the SAME text, by a write
   * that names one of its own approvers as a writer of it. What re-opens has to
   * ask for eyes that did not write the block, and that means every writer the
   * settled episode knew about, not only the ones the re-opening write names.
   * Nothing else records them: the pending entry is unset the moment the step
   * settles, and the contributor list is cumulative across every episode the
   * block has ever had.
   */
  by?: number[]
}

/**
 * A step that is still waiting.
 *
 * `by` are the accounts whose changes it is waiting on — its four-eyes
 * baseline — and `ok` the approvals collected against that same episode. An
 * edit landing on the block resets `ok`: those approvals were given to text
 * that has since moved.
 */
export interface PendingStep {
  by: number[]
  ok: Approval[]
  /**
   * Set on a flag the collaboration server mirrored ahead of the checkpoint
   * that earns it, so the mark follows the edit (`server/utils/collab-sidecar.ts`).
   * Drupal never writes the key, so its absence means witnessed, and the mirror
   * reads it to tell its own flags from Drupal's. It changes nothing about how
   * the flag is drawn or signed off.
   */
  estimated?: boolean
}

/** Prefix of the sidecar entry a frontmatter field is reviewed under. */
const FIELD_REVIEW_PREFIX = 'field:'

/**
 * The sidecar entry a frontmatter field is reviewed under: `field:<key>`.
 *
 * A review item need not be a block. A frontmatter field carries no block of
 * its own — the title's markdown heading is split off at the read boundary
 * (`server/utils/title-heading.ts`) — and a removed block has no text left to
 * hang a flag on, so both take an entry beside the blocks: a removed block
 * keeps its own id, marked `deleted`, and a field takes this key. A block id
 * is `[\w-]+`, so the colon keeps the two namespaces apart.
 *
 * `\Drupal\openkb_workflow\BlockReview::fieldItem()` builds the same string.
 */
export function fieldReviewKey(key: string): string {
  return `${FIELD_REVIEW_PREFIX}${key}`
}

/** The frontmatter key of a field's sidecar entry, `null` for any other entry. */
export function fieldKeyOf(id: string): string | null {
  return id.startsWith(FIELD_REVIEW_PREFIX) ? id.slice(FIELD_REVIEW_PREFIX.length) : null
}

/** The sidecar entry the page's title is reviewed under. */
export const TITLE_REVIEW_KEY = fieldReviewKey('title')

/** The sidecar key a step's pending flag is held under. */
export function pendingKey(step: ReviewStep): string {
  return `pending:${step}`
}

/** The sidecar key a step's latest completed sign-off is held under. */
export function reviewKey(step: ReviewStep): string {
  return `review:${step}`
}

// ---------------------------------------------------------------------------
// One block
// ---------------------------------------------------------------------------

/** Everything the sidecar holds for one block. */
export interface PageBlock {
  /** Absent on a block Drupal stamped unaccounted — nobody is recorded. */
  contributors?: Contributor[]
  /** Set where the draft holds the block in a place the live page does not. */
  moved?: boolean
  /** Set where the live page does not show the block at all. */
  added?: boolean
  /** Set where the draft no longer holds a block the live page shows. */
  deleted?: boolean
  /** A page file field's entry: the names of the files the draft changes. */
  files?: {
    added?: string[]
    removed?: string[]
    renamed?: { from: string, to: string }[]
    hidden?: string[]
    shown?: string[]
  }
  /** Present while the step is pending — the flag itself. */
  'pending:peer'?: PendingStep
  'pending:agent'?: PendingStep
  /** The latest completed sign-off. Byline data; it gates nothing. */
  'review:peer'?: Approval
  'review:agent'?: Approval
}

/** The whole sidecar: block id → what is known about that block. */
export type BlockMetaMap = Record<string, PageBlock>

/** Whether a step of this block is waiting for review. */
export function isPending(block: PageBlock | undefined, step: ReviewStep): boolean {
  return !!block?.[pendingKey(step) as 'pending:peer']
}

/** The accounts whose changes a step is still waiting on. */
export function contributorsSince(block: PageBlock | undefined, step: ReviewStep): number[] {
  return block?.[pendingKey(step) as 'pending:peer']?.by ?? []
}

/** The latest completed sign-off on a step, if there is one. */
export function reviewOf(block: PageBlock | undefined, step: ReviewStep): Approval | undefined {
  return block?.[reviewKey(step) as 'review:peer']
}

/**
 * Who is looking at a block, as far as the review rule is concerned.
 *
 * `isAdmin` is the ADR 0002 exception — an account that may moderate clears
 * anything, its own writing included. It is
 * `\Drupal\openkb_workflow\ReviewPolicy::mayModerate()`, reported per
 * page on the moderation status; reported, never trusted, since the
 * checkpoint re-derives it.
 */
export interface Reviewer {
  uid: number | null
  isAdmin: boolean
}

/**
 * Whether this reviewer may sign this step of this block off.
 *
 * The client half of `\Drupal\openkb_workflow\BlockReview::mayApprove()`,
 * derived the same way `blockers()` is and for the same reason: the projection
 * draws the affordance, Drupal still authorizes the write. A raced sign-off
 * is answered by the checkpoint's own refusal, never by this.
 *
 * Three things it says, all of them the server's:
 *
 *  - a step that is not pending has nothing to sign off;
 *  - `agent` asks for a human, not a second one, so any account clears it;
 *  - `peer` is four-eyes — an episode naming only this account is the
 *    self-approval the rule exists to withhold; one naming nobody has no
 *    author to exclude, so any account clears it (ADR 0004). A co-author
 *    whose approval is already recorded waits for the others.
 *
 * A flag the collaboration server estimated ahead of its checkpoint answers the
 * same three questions and reads no differently. Its baseline is the writer set
 * that server witnessed — the one it will state to Drupal — and the checkpoint
 * carries the sign-off, so the episode and the sign-off reach Drupal's record
 * in the same write.
 */
export function mayApprove(
  block: PageBlock | undefined,
  step: ReviewStep,
  reviewer: Reviewer,
): boolean {
  if (!isPending(block, step) || reviewer.uid == null) return false
  if (step === 'agent' || reviewer.isAdmin) return true
  if (hasApproved(block, step, reviewer.uid)) return false
  const writers = contributorsSince(block, step)
  return !(writers.length === 1 && writers[0] === reviewer.uid)
}

/**
 * Whether this account has an approval recorded on a pending step.
 *
 * `\Drupal\openkb_workflow\BlockReview::hasApproved()`.
 */
export function hasApproved(block: PageBlock | undefined, step: ReviewStep, uid: number | null): boolean {
  const approvals = block?.[pendingKey(step) as 'pending:peer']?.ok ?? []
  return approvals.some(approval => approval?.uid === uid)
}

/**
 * The blocks holding up a publication, as block id → the steps they owe.
 *
 * The client derives this from the mirrored sidecar to disable Publish and
 * fill the drawer, and Drupal derives the same thing from storage to refuse
 * the write. Two derivations of one rule, never one trusting the other: a
 * raced refusal comes back as the server's own list.
 *
 * `steps` is the space's policy — which steps it asks for. Each block's owed
 * list reads in {@link REVIEW_STEPS} order, agent first.
 */
export function blockers(
  map: BlockMetaMap,
  steps: readonly ReviewStep[] = REVIEW_STEPS,
): Record<string, ReviewStep[]> {
  const out: Record<string, ReviewStep[]> = {}
  for (const id of Object.keys(map).sort()) {
    const owed = owedSteps(map[id], steps)
    if (owed.length > 0) out[id] = owed
  }
  return out
}

/**
 * The review steps one block owes before the page may publish.
 *
 * An enforced step that is pending, and any pending step naming no writer:
 * nobody may wave unaccounted writing through by policy, so it is owed in
 * every space (`\Drupal\openkb_workflow\BlockReview::blockers()`).
 */
export function owedSteps(
  block: PageBlock | undefined,
  steps: readonly ReviewStep[] = REVIEW_STEPS,
): ReviewStep[] {
  return REVIEW_STEPS.filter(step => isPending(block, step)
    && (steps.includes(step) || contributorsSince(block, step).length === 0))
}

/** What a read surface needs about one block. */
export interface BlockByline {
  /** Every contributor, most recent edit first. */
  contributors: NamedContributor[]
  /** The steps still waiting. */
  pending: ReviewStep[]
  /** The latest completed sign-off per step. */
  review: Partial<Record<ReviewStep, NamedApproval>>
}

/**
 * The read-time projection of one block: who wrote it, and what review it has
 * had or still owes.
 *
 * Note what is *not* here: a "reviewed" verdict for a block the sidecar says
 * nothing about. Such a block owes nothing, which is not the same as having
 * been read, and rendering it as a tick would credit a review nobody gave.
 *
 * Names are the current ones, from `names`.
 */
export function blockByline(block: PageBlock | undefined, names: ActorNames = NO_ACTOR_NAMES): BlockByline {
  const contributors = (block?.contributors ?? [])
    .map(c => ({
      ...c,
      name: userName(names, c.uid),
      via: c.agent ? names.agents[c.agent] ?? UNKNOWN_AGENT : null,
    }))
    .sort((a, b) => b.lastEdit - a.lastEdit)
  const review: Partial<Record<ReviewStep, NamedApproval>> = {}
  for (const step of REVIEW_STEPS) {
    const recorded = reviewOf(block, step)
    if (recorded) review[step] = { ...recorded, name: userName(names, recorded.uid) }
  }
  return {
    contributors,
    pending: REVIEW_STEPS.filter(step => isPending(block, step)),
    review,
  }
}

/** The name shown for an account that is gone; matches ActorNames::UNKNOWN_USER. */
export const UNKNOWN_USER = 'Unknown'

/** The name shown for an agent client that is gone; matches ActorNames::UNKNOWN_AGENT. */
export const UNKNOWN_AGENT = 'an agent'

/** An account's current display name, or null when it is unknown. */
export function userName(names: ActorNames, uid: number | null): string | null {
  return uid === null ? null : names.users[String(uid)] ?? null
}

/** Whether a block's sidecar entry says anything worth rendering. */
export function hasRecord(byline: BlockByline): boolean {
  return byline.contributors.length > 0
    || byline.pending.length > 0
    || Object.keys(byline.review).length > 0
}

// ---------------------------------------------------------------------------
// Codec
// ---------------------------------------------------------------------------

/** The sidecar format version {@link serializeBlockMeta} writes. */
export const BLOCK_META_VERSION = 1

/** The stored sidecar: the format version and the blocks. */
export interface StoredBlockMeta {
  v: typeof BLOCK_META_VERSION
  blocks: BlockMetaMap
}

/**
 * Parse the stored sidecar JSON into its blocks; empty, invalid or another
 * version yields an empty map.
 */
export function parseBlockMeta(raw: string | null | undefined): BlockMetaMap {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Partial<StoredBlockMeta> | null
    if (!parsed || typeof parsed !== 'object' || parsed.v !== BLOCK_META_VERSION) return {}
    const blocks = parsed.blocks
    return blocks && typeof blocks === 'object' && !Array.isArray(blocks) ? blocks : {}
  }
  catch {
    return {}
  }
}

/**
 * One contributor with its properties in a fixed order, so two entries holding
 * the same values stringify identically no matter how they were built (parsed
 * from Drupal, merged in the Y.Doc).
 */
function canonicalContributor(c: Contributor): Contributor {
  return {
    uid: c.uid ?? null,
    agent: c.agent ?? null,
    lastEdit: c.lastEdit,
  }
}

/**
 * One block in canonical form: block-level keys first in key order, then
 * `contributors` sorted by actor identity. The contributors reach this in
 * whatever order the Y.Map happened to iterate its keys in, which is not part
 * of the data — sorting here is what keeps the commit dirty-check from
 * flapping on it.
 */
function canonicalBlock(block: PageBlock): PageBlock {
  const { contributors, ...rest } = block
  const ordered: Record<string, unknown> = {}
  for (const key of Object.keys(rest).sort()) ordered[key] = (rest as Record<string, unknown>)[key]
  return {
    ...ordered,
    contributors: [...(contributors ?? [])]
      .sort((a, b) => (contributorKey(a) < contributorKey(b) ? -1 : 1))
      .map(canonicalContributor),
  } as PageBlock
}

/**
 * Serialize the sidecar canonically — the format version, sorted block ids,
 * and within a block sorted contributors with fixed property order — so equal
 * sidecars produce byte-identical JSON and the commit's dirty check stays
 * deterministic. Returns '' for an empty map so a page with no history stores
 * nothing.
 */
export function serializeBlockMeta(map: BlockMetaMap): string {
  const ids = Object.keys(map).sort()
  if (ids.length === 0) return ''
  const ordered: BlockMetaMap = {}
  for (const id of ids) ordered[id] = canonicalBlock(map[id]!)
  const stored: StoredBlockMeta = { v: BLOCK_META_VERSION, blocks: ordered }
  return JSON.stringify(stored)
}

// ---------------------------------------------------------------------------
// The sidecar in the session document
// ---------------------------------------------------------------------------

/**
 * The sidecar as it lives in the session Y.Doc (OKB-83): ONE flat Y.Map whose
 * keys carry both coordinates of a value — which block, and which field of it:
 *
 *   blockMeta: Y.Map
 *     ├─ "<blockId>\0c:<contributorKey>" → Contributor   // one actor's entry
 *     ├─ "<blockId>\0pending:peer"       → PendingStep
 *     └─ "<blockId>\0<anything else>"    → unknown       // block-level extras
 *
 * The keys carry both coordinates because Y.Map merges per key and nothing
 * else: two peers contributing to the SAME block each write only their own
 * actor's key, so both entries survive the merge. Holding a block's entry as
 * ONE value — a plain object, or a nested Y.Map under the block's key — cannot
 * do that. The plain object loses a whole peer's contribution to
 * last-writer-wins; the nested map loses it only in the window where both
 * peers first touch the block, because the map itself still has to be
 * *created* under one key and that create is last-writer-wins too. A flat key
 * is only ever set, never created, so no such window exists.
 *
 * Keys other than the contributor entries are passed through in both
 * directions untouched, so state beyond them needs no migration — which is how
 * the review flags, which only Drupal ever writes, ride through here.
 *
 * A document may still hold a whole block's entry under the bare block id,
 * from a session that predates this structure. Such an entry is read
 * transparently ({@link readBlockMeta}, and the fields written since override
 * it); nothing rewrites it in place, because the next seed aligns the map to
 * Drupal's own entries and the bare key goes with the rest.
 */

/** Marks a block field as one contributor's entry. */
export const CONTRIBUTOR_PREFIX = 'c:'

/** Separates the block id from the field name; a block id cannot hold NUL. */
const FIELD_SEPARATOR = '\u0000'

/** The root sidecar map of a session document. */
export function blockMetaRoot(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap('blockMeta')
}

/** The key one field of one block's entry is held under. */
export function fieldKey(blockId: string, field: string): string {
  return blockId + FIELD_SEPARATOR + field
}

/** Splits a sidecar key; `field` is null for a whole-block entry. */
function splitKey(key: string): { blockId: string, field: string | null } {
  const at = key.indexOf(FIELD_SEPARATOR)
  return at === -1
    ? { blockId: key, field: null }
    : { blockId: key.slice(0, at), field: key.slice(at + FIELD_SEPARATOR.length) }
}

/** Contributors in actor-identity order — a Y.Map's key order is not data. */
function sorted(contributors: Contributor[]): Contributor[] {
  return [...contributors].sort((a, b) => (contributorKey(a) < contributorKey(b) ? -1 : 1))
}

/** A whole-block value as plain JSON, or null when it holds nothing. */
export function toPageBlock(value: unknown): PageBlock | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const block = value as PageBlock
  return { ...block, contributors: sorted(block.contributors ?? []) }
}

/** The fields one block's entry decomposes into, keyed as stored. */
export function toBlockFields(block: PageBlock): Record<string, unknown> {
  const { contributors, ...rest } = block
  const fields: Record<string, unknown> = { ...rest }
  for (const c of contributors ?? []) fields[CONTRIBUTOR_PREFIX + contributorKey(c)] = c
  return fields
}

/**
 * The whole sidecar of a session document as plain JSON — a read surface's
 * view of it.
 *
 * The client's, in practice: `useEditorSession` re-reads this on every change
 * to the map and projects it into marks, bylines and the review drawer. The
 * commit path does not go through here — it sends Drupal the text, the window
 * and `based_on_changed`, and Drupal derives the sidecar itself. So a live
 * estimate (`server/utils/collab-sidecar.ts`) is read here and reaches Drupal
 * on no path.
 */
export function readBlockMeta(doc: Y.Doc): BlockMetaMap {
  const out: BlockMetaMap = {}
  const contributors = new Map<string, Map<string, Contributor>>()

  // Whole-block entries first, so the fields written since override them.
  for (const [key, value] of blockMetaRoot(doc).entries()) {
    const { blockId, field } = splitKey(key)
    if (field !== null) continue
    const block = toPageBlock(value)
    if (!block) continue
    out[blockId] = { ...block, contributors: [] }
    contributors.set(blockId, new Map((block.contributors ?? []).map(c => [contributorKey(c), c])))
  }

  for (const [key, value] of blockMetaRoot(doc).entries()) {
    const { blockId, field } = splitKey(key)
    if (field === null) continue
    out[blockId] ??= { contributors: [] }
    if (!field.startsWith(CONTRIBUTOR_PREFIX)) {
      (out[blockId] as unknown as Record<string, unknown>)[field] = value
      continue
    }
    const byActor = contributors.get(blockId) ?? new Map<string, Contributor>()
    contributors.set(blockId, byActor)
    byActor.set(field.slice(CONTRIBUTOR_PREFIX.length), value as Contributor)
  }

  for (const [blockId, byActor] of contributors) {
    out[blockId]!.contributors = sorted([...byActor.values()])
  }
  return out
}

/**
 * Aligns the sidecar to exactly `parsed`: fields of blocks it does not hold
 * are dropped, and every field it does hold is (re)written where it differs.
 * Must run inside the caller's transaction — this is the seed path, which
 * brings the whole document in line in one update, and it is how Drupal's
 * review flags reach the live session.
 */
export function writeBlockMeta(doc: Y.Doc, parsed: BlockMetaMap): void {
  const root = blockMetaRoot(doc)
  const wanted = new Map<string, unknown>()
  for (const [blockId, block] of Object.entries(parsed)) {
    for (const [field, value] of Object.entries(toBlockFields(block))) {
      wanted.set(fieldKey(blockId, field), value)
    }
  }
  for (const key of [...root.keys()]) {
    if (!wanted.has(key)) root.delete(key)
  }
  for (const [key, value] of wanted) {
    if (!sameValue(root.get(key), value)) root.set(key, value)
  }
}

/**
 * Value equality of two stored fields, through the canonical contributor form —
 * so the property order of a contributor parsed from Drupal is not a
 * difference. Other fields compare as plain JSON.
 */
function sameValue(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown) =>
    value && typeof value === 'object' && 'lastEdit' in (value as Contributor)
      ? JSON.stringify(canonicalContributor(value as Contributor))
      : JSON.stringify(value ?? null)
  return canonical(a) === canonical(b)
}

// ---------------------------------------------------------------------------
// Block ids in the content
// ---------------------------------------------------------------------------

/**
 * Stable block ids (`{#b-…}`) as a structured ProseMirror attribute.
 *
 * comark reads a block's `{#id}` as that block's `id` prop, and the editor
 * engine maps it onto `attrs.id` and back (shared/comark/pm-mapper.ts), so the
 * id lives structurally in the ProseMirror / Y.js document while the stored
 * markdown keeps a form Drupal finds with a regex instead of a parser.
 *
 * ## Granularity: TOP-LEVEL blocks only
 *
 * A review unit is a **direct child of the document**:
 *
 *   - `paragraph` / `heading` — a trailing `{#id}` (`Title {#b-1}` →
 *     `["h2",{"id":"b-1"}]`).
 *   - the block components (`#shared/utils/comark-components`) — component
 *     fences, which carry the id via the `#id` fence-prop shorthand, except a
 *     file-less image, which has no fence and trails `{#id}` after its
 *     `![…](…)` line.
 *   - the containers in {@link WRAPPED_BLOCK_TYPES} — a `::block{#id}` fence.
 *
 * Nested blocks bear no id: a paragraph inside a table cell or a list item is
 * not a review unit, and its id is not written.
 */

/**
 * Top-level block types that carry their id as a trailing `{#id}`.
 * These are the only native blocks comark parses a trailing attribute onto.
 */
export const TEXT_BLOCK_TYPES = new Set(['paragraph', 'heading'])

/**
 * Container blocks comark has no attribute syntax for — a trailing `{#id}`
 * lands on the wrong node or corrupts the block. They carry their id by
 * riding inside a `::block{#id}` wrapper fence in the serialized markdown,
 * which comark dissolves onto the block it wraps; the live document holds the
 * plain node with `attrs.id`.
 */
export const WRAPPED_BLOCK_TYPES = new Set([
  'table',
  'taskList',
  'bulletList',
  'orderedList',
  'codeBlock',
  'blockquote',
  'horizontalRule',
])

/**
 * Every block type that bears a stable id: text blocks (trailing `{#id}`),
 * component fences (`#id` fence-prop shorthand) and wrapped containers
 * (`::block{#id}` fence). These are the review units: the coherence sweep
 * mints an id for each of them and prunes the sidecar to their ids. Only ever
 * applied to direct children of the document. With every producible type
 * id-bearing, nothing an editor writes is unaddressable.
 */
export const ID_BEARING_TYPES = new Set([
  ...TEXT_BLOCK_TYPES,
  ...WRAPPED_BLOCK_TYPES,
  ...listBlockComponentDeclarations().map(declaration => declaration.tag),
])

/**
 * Whether a top-level block holds nothing Drupal would store.
 *
 * Drupal's segmentation drops empty chunks, so an empty text block is not a
 * block there: it can owe no review step and no edit can be credited to it.
 * The editor keeps one after any block that is not a paragraph, so that a
 * reader has somewhere to click below the last one.
 */
export function holdsNothing(node: { type: { name: string }, content: { size: number } }): boolean {
  return TEXT_BLOCK_TYPES.has(node.type.name) && node.content.size === 0
}

/** The `b-` prefix every minted id uses, matching the corpus fixtures. */
export const BLOCK_ID_PREFIX = 'b-'

/** A random-source seam so the minter is deterministic under test. */
export type IdSource = () => string

/**
 * Default id source: `b-` + 8 hex chars. Uses Web Crypto where available
 * (browser + Node ≥ 19 global `crypto`), falling back to a pseudo-random draw
 * only if it is not — ids need only be unique within a document, not
 * unguessable.
 */
const defaultIdSource: IdSource = () => {
  const g = (globalThis as { crypto?: Crypto }).crypto
  if (g?.getRandomValues) {
    const bytes = g.getRandomValues(new Uint8Array(4))
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  }
  // No Web Crypto: fall back to Math.random. Not for security — collision
  // avoidance within one document only, and the coherence sweep dedupes.
  return Math.floor(Math.random() * 0x1_0000_0000).toString(16).padStart(8, '0')
}

/** Mints a fresh block id (`b-<hex>`). */
export function mintBlockId(source: IdSource = defaultIdSource): string {
  return BLOCK_ID_PREFIX + source()
}

/**
 * The id a node carries, or null when absent or blank.
 *
 * Takes either node representation — the editor walks live ProseMirror nodes,
 * the commit pipeline walks the JSON, and a block whose id one of them reads
 * and the other does not is a block the review model can flag but never credit.
 * Both carry the answer in the same place, so both read it the same way.
 */
export function blockIdOf(node: { attrs?: unknown }): string | null {
  const id = (node.attrs as { id?: unknown } | undefined)?.id
  return typeof id === 'string' && id !== '' ? id : null
}

/** Whether a node is a review unit when found as a direct child of the doc. */
export function isIdBearing(node: JSONContent): boolean {
  return !!node.type && ID_BEARING_TYPES.has(node.type)
}

/** The document's direct children, or an empty list. */
function topLevel(doc: JSONContent): JSONContent[] {
  return doc.content ?? []
}

/**
 * Every block id currently present at the top level of a document. Nested
 * nodes are not scanned — they are not review units and any `id` attribute
 * left on one (e.g. a top-level paragraph dragged into a list) is inert.
 */
export function collectBlockIds(doc: JSONContent, into: Set<string> = new Set()): Set<string> {
  for (const node of topLevel(doc)) {
    const id = blockIdOf(node)
    if (id && isIdBearing(node)) into.add(id)
  }
  return into
}

/**
 * The id each top-level block reaches Drupal under, by position: `ids` holds
 * every top-level block's id, `null` for one with none or not id-bearing.
 *
 * A shared id stays on the occurrence `keepers` names (default: the first in
 * document order); every other occurrence gets `<id>-<n>`, the lowest `n` from
 * 2 that no block in the document wears. The suffix follows position, so two
 * copies of one id that swap places swap ids. Derived rather than drawn at
 * random: this runs on every serialization, and the same document has to reach
 * Drupal as the same bytes, with the same ids, every time — or a document
 * nobody edits writes a revision at every quiet interval and its blocks' review
 * history moves with each one.
 *
 * Exported so the session's accounting names a duplicate by the id the commit
 * will give it (see `blockPrints` in server/utils/collab-attribution.ts).
 */
export function resolveSharedIds(
  ids: readonly (string | null)[],
  keepers?: ReadonlyMap<string, number>,
): (string | null)[] {
  const seen = new Set(ids.filter((id): id is string => id !== null))
  const worn = new Map<string, number>()
  return ids.map((id) => {
    if (id === null) return null
    const occurrence = worn.get(id) ?? 0
    worn.set(id, occurrence + 1)
    if (occurrence === (keepers?.get(id) ?? 0)) return id
    let n = 2
    while (seen.has(`${id}-${n}`)) n++
    seen.add(`${id}-${n}`)
    return `${id}-${n}`
  })
}

/**
 * The shared top-level id pass. `fillMissing` decides whether a block with no
 * id gets one; a **duplicated** id is always re-minted, and `keepers` says
 * which occurrence keeps it, by default the first in document order.
 *
 * Which occurrence keeps the id is load-bearing rather than arbitrary: it is
 * the block the session's accounting described, and therefore the block every
 * comment, contributor and sign-off already points at. Nothing downstream has to
 * follow a rename, because nothing was ever keyed on the occurrence that loses
 * it. That answer is worked out once, in the accounting, from what the block
 * held before rather than from where in the document it sits — see
 * {@link sharedIdKeepers} in server/utils/collab-attribution.ts, which is what
 * a caller hands in here.
 *
 * Document order stands where nothing better is known: for a caller with no
 * accounting behind it, and for an id whose
 * occurrences the accounting could not tell apart.
 *
 * An ordinal naming an occurrence this document does not have leaves the id on
 * nothing: every block wearing it is re-minted, and each lands unaccounted,
 * holding publishing until somebody signs it off. That is the safe
 * direction for an answer that no longer fits — writing is held back for
 * review, never handed to the wrong account — and it is not reachable from a
 * checkpoint, where the pass and the serialization see one document.
 */
function idPass(
  doc: JSONContent,
  source: IdSource,
  fillMissing: boolean,
  keepers?: ReadonlyMap<string, number>,
): IdPassResult {
  // Every id already in the document, so that no re-mint can land on one.
  const seen = collectBlockIds(doc)
  const minted: string[] = []

  function fresh(): string {
    let id = mintBlockId(source)
    while (seen.has(id)) id = mintBlockId(source)
    seen.add(id)
    minted.push(id)
    return id
  }

  const ids = topLevel(doc).map(node => isIdBearing(node) ? blockIdOf(node) : null)
  const resolved = resolveSharedIds(ids, keepers)
  for (const [at, id] of resolved.entries()) {
    if (id === null || id === ids[at]) continue
    seen.add(id)
    minted.push(id)
  }

  const content = topLevel(doc).map((node, at) => {
    if (!isIdBearing(node)) return node
    const id = resolved[at] ?? null
    if (id === null) {
      return fillMissing ? { ...node, attrs: { ...(node.attrs ?? {}), id: fresh() } } : node
    }
    return id === blockIdOf(node) ? node : { ...node, attrs: { ...(node.attrs ?? {}), id } }
  })

  return { json: { ...doc, content }, minted }
}

/** What an id pass produced: the new tree and the ids it minted. */
export interface IdPassResult {
  json: JSONContent
  minted: string[]
}

/**
 * Brings a document's top-level ids into a coherent state: every id-bearing
 * block has an id, and every id is unique. Returns a NEW tree plus the list of
 * minted ids (empty when nothing needed one). Pure — the input is untouched.
 *
 * This is the authoritative minter, and the backstop for any block a live
 * editor did not id. Note that it stamps ids onto blocks nobody edited, so the
 * commit path uses the narrower {@link dedupeBlockIds} instead — a commit must
 * not rewrite content the session never touched.
 */
export function mintMissingIds(
  doc: JSONContent,
  source: IdSource = defaultIdSource,
): IdPassResult {
  return idPass(doc, source, true)
}

/**
 * Re-mints only the top-level ids that are *duplicated*, leaving id-less
 * blocks id-less. `keepers` names the occurrence that keeps each shared id;
 * without it, the first in document order does.
 *
 * Splitting a block (Enter at its end) hands the new half a verbatim copy of
 * the original's attributes, id included — so without this, two blocks would
 * share one sidecar key and their contributions would merge into whichever the
 * sidecar happened to resolve. An aliased key is worse than a missing one: a
 * block with no id simply carries no record yet.
 *
 * The replacement is derived from the duplicated id rather than drawn fresh, so
 * a document whose duplicate nobody resolves still serializes to the same bytes
 * every time — see {@link resolveSharedIds}.
 */
export function dedupeBlockIds(
  doc: JSONContent,
  keepers?: ReadonlyMap<string, number>,
  source: IdSource = defaultIdSource,
): IdPassResult {
  return idPass(doc, source, false, keepers)
}
