/**
 * The frontmatter of OpenKB Markdown: OKF keys (Open Knowledge Format,
 * https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md, §4.1, §5).
 *
 * The one builder of it. Every Markdown read of a page writes this block:
 * `.md`, `draft.md`, `.okf.md`, `.openkb.md`, the MCP read tools, and Drupal's
 * `tool_api__get_page` through the sidecar route `/api/comark/page-markdown`.
 *
 * - OKF keys first: `type`, `title`, `description`, `tags`, `status`.
 * - Every other exposed field as an extension key `x-openkb-<key>`: our
 *   convention, OKF allows any key.
 * - Then trust (`generated`, `verified`) and `sources`.
 * - A key is written only when it has a value; `type`, `title` and `status` always.
 * - A reference reads as its label, a user reference as the user's name.
 *
 * The exposed fields are the `frontmatter` form display, published as JSON
 * Schema by `GET /openkb/schema` and read through {@link FieldSpec}. There is
 * no field list in this file.
 */
import { stringify as stringifyYaml } from 'yaml'
import { REVIEW_STEPS, reviewOf, type ActorNames, type BlockMetaMap, type Contributor } from '#shared/page-blocks'
import type { EntityRef, FieldSpec, FieldValues } from '#shared/entity-fields'
import { changedToMs } from '#shared/utils/kb-meta'
import type { OkfSource } from './okf'
import { OKF_ORIGIN_KEY } from './okf-bundle'

/** The prefix of OpenKB's own frontmatter keys. */
const OKF_EXTENSION_PREFIX = 'x-openkb-'

/** Exported keys no write sets: status, trust, citations, the source site. */
const READ_ONLY_KEYS = new Set(['status', 'generated', 'verified', 'sources', OKF_ORIGIN_KEY])

/** The actor of a write no account made. */
const SYSTEM_ACTOR = 'process:openkb'

/** The type a page without one is written with. */
const DEFAULT_TYPE = 'Page'

/** The keys OKF names that come from exposed fields. */
const OKF_FIELD_KEYS = new Set(['type', 'description', 'tags'])

/** A `generated` or `verified` event (§5.2). */
interface OkfEvent {
  by: string
  at: string
  /** The actor's display name. */
  'x-openkb-name'?: string
}

/** The page-level trust fields. */
interface OkfTrust {
  generated?: OkfEvent
  verified?: OkfEvent[]
}

/** Everything the frontmatter of one page is built from. */
export interface PageFrontmatterInput {
  title: string
  /** The exposed fields, in display order: {@link projectFields}. */
  fields: Record<string, unknown>
  /** The moderation state of the revision read. */
  moderationState: string | null
  blockMeta: BlockMetaMap
  names: ActorNames
  /** The page's changed time, in seconds. */
  changed: number | null
  /** The page's citations, as `pageSources()` of ./okf.ts answers them. */
  sources: OkfSource[]
}

/**
 * The exposed fields of a node, in form-display order. Missing values default
 * to `null` / `[]`: this is the structured `frontmatter` the MCP tools answer,
 * keyed as `updateFields` takes them.
 */
export function projectFields(
  specs: FieldSpec[],
  values: FieldValues,
): Record<string, unknown> {
  const projected: Record<string, unknown> = {}
  for (const spec of specs) {
    const value = values[spec.key]
    projected[spec.key] = value ?? (spec.multiple ? [] : null)
  }
  return projected
}

/**
 * The fields of an exported frontmatter block, keyed as `updateFields` takes them.
 *
 * - `x-openkb-<key>` is `<key>`.
 * - The read-only keys are left out and returned as `skipped`.
 */
export function fieldsOfExportedFrontmatter(frontmatter: Record<string, unknown>): { fields: Record<string, unknown>, skipped: string[] } {
  const fields: Record<string, unknown> = Object.create(null)
  const skipped: string[] = []
  for (const [key, value] of Object.entries(frontmatter)) {
    if (READ_ONLY_KEYS.has(key)) {
      skipped.push(key)
      continue
    }
    fields[key.startsWith(OKF_EXTENSION_PREFIX) ? key.slice(OKF_EXTENSION_PREFIX.length) : key] = value
  }
  return { fields, skipped }
}

/** Builds the frontmatter of one page. */
export function pageFrontmatter(page: PageFrontmatterInput): Record<string, unknown> {
  return {
    ...okfFrontmatter(page.title, page.fields, page.moderationState),
    ...okfTrust(page.blockMeta, page.names, page.changed),
    ...(page.sources.length > 0 ? { sources: page.sources } : {}),
  }
}

/** Writes the frontmatter as a YAML block above the body. */
export function pageMarkdown(frontmatter: Record<string, unknown>, body: string): string {
  const yaml = stringifyYaml(frontmatter).replace(/\n$/, '')
  return `---\n${yaml}\n---\n${body ? `\n${body}` : ''}`
}

/** Returns a page's changed time in seconds, as a CE read carries it. */
export function pageChangedSeconds(value: unknown): number | null {
  const ms = changedToMs(typeof value === 'string' || typeof value === 'number' ? value : null)
  return ms === null ? null : ms / 1000
}

/** Builds the descriptive keys: the OKF keys first, every other field as an extension key. */
function okfFrontmatter(
  title: string,
  fields: Record<string, unknown>,
  moderationState: string | null,
): Record<string, unknown> {
  const type = plainValues(fields.type)[0] ?? DEFAULT_TYPE
  const description = plainValues(fields.description)[0]
  const tags = plainValues(fields.tags)
  const extensions: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (OKF_FIELD_KEYS.has(key)) continue
    const plain = plainValues(value)
    if (plain.length === 0) continue
    extensions[OKF_EXTENSION_PREFIX + key] = Array.isArray(value) ? plain : plain[0]
  }
  return {
    type,
    title,
    ...(description ? { description } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    status: okfStatus(moderationState),
    ...extensions,
  }
}

/**
 * Returns a field value as strings, empty values dropped.
 *
 * A reference is its label; until the label resolves, its id.
 */
function plainValues(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value) ? value : [value]
  return list.flatMap((item) => {
    if (item === null || item === undefined || item === '') return []
    if (typeof item === 'object') {
      const ref = item as EntityRef
      const plain = ref.label || ref.id
      return plain ? [plain] : []
    }
    return [String(item)]
  })
}

/** Returns the OKF `status` (§5.4) of a moderation state. */
function okfStatus(moderationState: string | null): string {
  if (moderationState === 'archived') return 'deprecated'
  if (moderationState === null || moderationState === 'published') return 'stable'
  return 'draft'
}

/**
 * Rolls the sidecar up to page level.
 *
 * - `generated`: the latest contribution to any block, by whoever made it.
 *   A page without a sidecar record (seeded content) takes its changed time,
 *   by `process:openkb`: the page read names no revision author.
 * - `verified`: one event per account that signed a block off, at its latest
 *   sign-off. Only events at or after `generated.at` are current (§5.3), so
 *   only those are written.
 * - Removed blocks count for neither.
 */
function okfTrust(meta: BlockMetaMap, names: ActorNames, changed: number | null): OkfTrust {
  const blocks = Object.values(meta).filter(block => !block.deleted)
  let latest: Contributor | null = null
  for (const block of blocks) {
    for (const contributor of block.contributors ?? []) {
      if (!latest || contributor.lastEdit > latest.lastEdit) latest = contributor
    }
  }

  const signedAt = new Map<number, number>()
  for (const block of blocks) {
    for (const step of REVIEW_STEPS) {
      const review = reviewOf(block, step)
      if (!review?.uid) continue
      signedAt.set(review.uid, Math.max(signedAt.get(review.uid) ?? 0, review.at))
    }
  }

  let generated: OkfEvent | undefined
  if (latest) {
    generated = generatedEvent(latest, names)
  }
  else if (changed) {
    generated = okfTrustEvent(SYSTEM_ACTOR, changed, undefined)
  }
  const since = latest?.lastEdit ?? changed ?? 0
  const verified = [...signedAt]
    .filter(([, at]) => at >= since)
    .sort(([, a], [, b]) => a - b)
    .map(([uid, at]) => okfTrustEvent(humanActor(uid), at, names.users[uid]))

  return {
    ...(generated ? { generated } : {}),
    ...(verified.length > 0 ? { verified } : {}),
  }
}

/**
 * Builds the `generated` event of one contribution (§7).
 *
 * - A direct edit: `human:<uid>`.
 * - A write without an account, such as a programmatic save: `process:openkb`.
 * - An edit through an agent client: `<client>/unknown`, as OpenKB does not
 *   record the model.
 */
function generatedEvent(contributor: Contributor, names: ActorNames): OkfEvent {
  const person = contributor.uid ? names.users[contributor.uid] : undefined
  if (!contributor.agent) {
    return okfTrustEvent(contributor.uid ? humanActor(contributor.uid) : SYSTEM_ACTOR, contributor.lastEdit, person)
  }
  const client = names.agents[contributor.agent] ?? 'agent'
  const name = person ? `${person} via ${client}` : client
  return okfTrustEvent(`${actorSlug(client)}/unknown`, contributor.lastEdit, name)
}

/** Builds a `generated` or `verified` event, its time in RFC 3339 date-time form. */
function okfTrustEvent(by: string, seconds: number, name: string | undefined): OkfEvent {
  const at = new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  return name ? { 'by': by, 'at': at, 'x-openkb-name': name } : { by, at }
}

/** Returns the actor of an account. */
function humanActor(uid: number): string {
  return `human:${uid}`
}

/** Turns an agent client's label into the producer part of an actor. */
function actorSlug(label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return slug || 'agent'
}
