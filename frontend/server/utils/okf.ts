/**
 * A page as an OKF v0.3 concept document (Open Knowledge Format,
 * https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md).
 *
 * The Markdown OpenKB hands to outside systems, beside the internal `.md`
 * wire format. Whatever needs Drupal comes in through {@link OkfResolvers}.
 *
 * - Body (§4.2): CommonMark, GFM tables and footnotes only. Comark components
 *   are lowered to plain markdown, block ids dropped.
 * - Links (§6.1): `:doc` becomes a markdown link to {@link OkfResolvers.href}.
 * - Citations (§5.1): `:citation` becomes a `[^id]` footnote; its target goes
 *   into `sources`. The block version `v` has no OKF counterpart.
 * - Trust (§5.2, §5.3): the block sidecar rolled up to page level.
 * - Extension keys use the `x-openkb-` prefix (§4.1).
 *
 * The same pass, components kept ({@link OkfLowerOptions.simplify} off),
 * exports the body as OpenKB Markdown: each reference keeps its id and gets
 * what it resolves to beside it.
 */
import { stringify as stringifyYaml } from 'yaml'
import { parseMarkdownToComarkTree, renderComarkNodesToMarkdown } from '#shared/comark/markdown-engine'
import { isRawHtml } from '#shared/comark/pm-mapper'
import { escapeBareBraces, renderHandlers } from '#shared/comark/render-handlers'
import { comarkComponentDeclarations } from '#shared/utils/comark-components'
import { REVIEW_STEPS, reviewOf, type ActorNames, type BlockMetaMap, type Contributor } from '#shared/page-blocks'
import { Footnote } from 'comark/plugins/footnotes'
import {
  COMPONENT_TAGS,
  DROPPED_TAGS,
  HTML_ELEMENTS,
  collectCiteNids,
  collectDocNids,
  collectFileUuids,
  collectMentionUids,
  collectText,
  collectUserRefUids,
  type ComarkNode,
  type ComarkProps,
} from '#shared/utils/comark-tree'
import { DOC_LINK_TAG, docLinkTarget } from '#shared/utils/doc-links'
import { CITATION_TAG, citeKey, citeTarget, citeUrlTitle, type CiteTarget } from '#shared/utils/citations'
import { isUserRefsSchema, parseUserRefs } from '#shared/utils/comark-prop-types'
import type { FieldSpec, FieldValue, FieldValues } from '#shared/entity-fields'

/** The prefix of OpenKB's own frontmatter keys. */
export const OKF_EXTENSION_PREFIX = 'x-openkb-'

/** The actor of a write no account made. */
const SYSTEM_ACTOR = 'process:openkb'

/** The type a page without one is exported as. */
const DEFAULT_TYPE = 'Page'

/** A page as the resolvers answer it. */
export interface OkfPageRef {
  title: string
  path: string
}

/** A file as the resolvers answer it. */
export interface OkfFileRef {
  url: string
  name: string
}

/** What the conversion asks the caller for, each in one batch. */
export interface OkfResolvers {
  /** Pages the reader may see, by nid. Absent nids are not readable. */
  pages: (nids: number[]) => Promise<Record<number, OkfPageRef>>
  /** Display names by uid. */
  users: (uids: number[]) => Promise<Record<number, string>>
  /** Files the reader may download, by UUID. */
  files: (uuids: string[]) => Promise<Record<string, OkfFileRef>>
  /**
   * The link target of a page, or of one block of it.
   * - A single page: the absolute URL.
   * - A bundle: the path inside the bundle.
   */
  href: (page: { nid: number, path: string }, block: string | null) => string
}

/** One `sources` entry (§5.1). */
export interface OkfSource {
  id: string
  resource: string
  title?: string
}

/** A `generated` or `verified` event (§5.2). */
export interface OkfEvent {
  by: string
  at: string
  /** The actor's display name. */
  'x-openkb-name'?: string
}

/** The page-level trust fields. */
export interface OkfTrust {
  generated?: OkfEvent
  verified?: OkfEvent[]
}

/** Everything one page is exported from. */
export interface OkfPageInput {
  title: string
  /** The stored body, title heading split off, entities decoded. */
  body: string
  specs: FieldSpec[]
  values: FieldValues
  /** The moderation state of the exported revision. */
  moderationState: string | null
  blockMeta: BlockMetaMap
  names: ActorNames
  /** The page's changed time, in seconds. */
  changed: number | null
}

/** Builds the OKF document of one page. */
export async function buildOkfDocument(page: OkfPageInput, resolvers: OkfResolvers): Promise<string> {
  const { markdown, sources } = await lowerOkfBody(page.body, resolvers)
  const frontmatter = {
    ...okfFrontmatter(page.title, page.specs, page.values, page.moderationState),
    ...okfTrust(page.blockMeta, page.names, page.changed),
    ...(sources.length > 0 ? { sources } : {}),
  }
  const yaml = stringifyYaml(frontmatter).replace(/\n$/, '')
  return `---\n${yaml}\n---\n${markdown ? `\n${markdown}\n` : ''}`
}

/**
 * Builds the descriptive frontmatter: the OKF keys first, every other exposed field
 * as an extension key.
 *
 * - `type` and `tags` are plain strings: a reference contributes its label.
 * - A user reference reads as the user's name.
 */
export function okfFrontmatter(
  title: string,
  specs: FieldSpec[],
  values: FieldValues,
  moderationState: string | null,
): Record<string, unknown> {
  const type = plainValues(values.type)[0] ?? DEFAULT_TYPE
  const description = plainValues(values.description)[0]
  const tags = plainValues(values.tags)
  const extensions: Record<string, unknown> = {}
  for (const spec of specs) {
    if (spec.key === 'type' || spec.key === 'description' || spec.key === 'tags') continue
    const plain = plainValues(values[spec.key])
    if (plain.length === 0) continue
    extensions[OKF_EXTENSION_PREFIX + spec.key] = spec.multiple ? plain : plain[0]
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

/** Returns a field value as strings: a reference as its label, empty values dropped. */
function plainValues(value: FieldValue | undefined): string[] {
  const list = Array.isArray(value) ? value : [value]
  return list.flatMap((item) => {
    if (item === null || item === undefined || item === '') return []
    if (typeof item === 'object') return item.label ? [item.label] : []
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
export function okfTrust(meta: BlockMetaMap, names: ActorNames, changed: number | null): OkfTrust {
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

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

/** The body in OKF's markdown subset, and the sources its footnotes name. */
export interface OkfBody {
  markdown: string
  sources: OkfSource[]
}

/** How a body is lowered. */
export interface OkfLowerOptions {
  /**
   * Whether components become plain markdown, as OKF has them.
   * Off: the body stays OpenKB Markdown, its references resolved.
   */
  simplify: boolean
}

/** What the lowering pass works with: everything resolved up front. */
interface LowerContext {
  pages: Record<number, OkfPageRef>
  users: Record<number, string>
  files: Record<string, OkfFileRef>
  href: OkfResolvers['href']
  /** Source key → its entry, in order of first citation. */
  sources: Map<string, OkfSource>
}

/**
 * The elements comark's renderer writes as CommonMark or GFM, each with the
 * attributes it writes in that syntax. It writes any other element, and any
 * other attribute, as MDC.
 */
const MARKDOWN_ELEMENTS: Record<string, readonly string[]> = {
  'p': [],
  'h1': [],
  'h2': [],
  'h3': [],
  'h4': [],
  'h5': [],
  'h6': [],
  'blockquote': [],
  'hr': [],
  'br': [],
  'ul': ['class'],
  'ol': ['start'],
  'li': ['class'],
  'input': ['class', 'type', ':checked', ':disabled'],
  'pre': ['language'],
  'code': [],
  'table': [],
  'thead': [],
  'tbody': [],
  'tr': [],
  'th': ['style'],
  'td': ['style'],
  'em': [],
  'strong': [],
  'del': [],
  'a': ['href'],
  'img': ['src', 'alt', 'title'],
}

/** The classes comark writes a task list with: `- [x] …`. */
const TASK_LIST_CLASSES = new Set(['contains-task-list', 'task-list-item', 'task-list-item-checkbox'])

/** The style of an aligned table cell: `:--`, `:-:`, `--:`. */
const TABLE_CELL_ALIGNMENT = /^text-align:(left|center|right)$/

/** The block-level elements a lowered tree holds. */
const BLOCK_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'pre',
  'table', 'hr', 'details', 'div', 'section',
])

/** Lowers a stored comark body to OKF's markdown subset, or resolves its references only. */
export async function lowerOkfBody(
  body: string,
  resolvers: OkfResolvers,
  options: OkfLowerOptions = { simplify: true },
): Promise<OkfBody> {
  const tree = await parseMarkdownToComarkTree(body)
  const nids = new Set([...collectDocNids(tree), ...collectCiteNids(tree)])
  const uids = new Set([...collectMentionUids(tree), ...collectUserRefUids(tree)])
  const [pages, users, files] = await Promise.all([
    resolvers.pages([...nids]),
    resolvers.users([...uids]),
    resolvers.files(collectFileUuids(tree)),
  ])
  const ctx: LowerContext = { pages, users, files, href: resolvers.href, sources: new Map() }
  if (!options.simplify) {
    const nodes = escapeBareBraces(tree.map(node => resolveNode(node, ctx)))
    return { markdown: await renderComarkNodesToMarkdown(nodes, renderHandlers), sources: [] }
  }
  const nodes = lowerBlocks(tree, ctx)
  const sources = [...ctx.sources.values()]
  if (sources.length > 0) {
    nodes.push(await buildFootnoteSection(sources))
  }
  const markdown = await renderComarkNodesToMarkdown(nodes, { footnotes: Footnote })
  return { markdown, sources }
}

/**
 * Builds the footnote section comark's `Footnote` handler writes as one
 * `[^id]: …` line per source.
 *
 * The handler writes a definition's first child as it is, so each holds its
 * link already written as markdown.
 */
async function buildFootnoteSection(sources: OkfSource[]): Promise<ComarkNode> {
  const items = await Promise.all(sources.map(async (source) => {
    const link: ComarkNode = ['a', { href: source.resource }, source.title ?? source.resource]
    const definition = await renderComarkNodesToMarkdown([['p', {}, link]])
    return ['li', { id: `fn-${source.id}` }, definition] as ComarkNode
  }))
  return ['section', { class: 'footnotes' }, ['ol', {}, ...items]]
}

/** Builds the footnote reference comark's `Footnote` handler writes as `[^id]`. */
function buildFootnoteReference(id: string): ComarkNode {
  return ['sup', { class: 'footnote-ref' }, ['a', { id: `fnref-${id}` }, id]]
}

/** Returns a prop as a string; empty when it is none. */
function stringProp(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * Lowers nodes in a block context: runs of inline content become paragraphs.
 *
 * A component is a block of its own there: its inline output is not joined
 * with its neighbors'.
 */
function lowerBlocks(nodes: ComarkNode[], ctx: LowerContext): ComarkNode[] {
  const out: ComarkNode[] = []
  let run: ComarkNode[] = []
  for (const node of nodes) {
    const lowered = lowerNode(node, ctx)
    if (isComponent(node)) {
      out.push(...wrapInlineRuns(run), ...wrapInlineRuns(lowered))
      run = []
    }
    else {
      run.push(...lowered)
    }
  }
  out.push(...wrapInlineRuns(run))
  return out
}

/** Tells whether a parsed node is a component, built or not. */
function isComponent(node: ComarkNode): boolean {
  return typeof node !== 'string' && !!node[0] && !HTML_ELEMENTS.has(node[0]) && !isRawHtml(node)
}

/** Wraps each run of inline nodes between blocks into a paragraph. */
function wrapInlineRuns(nodes: ComarkNode[]): ComarkNode[] {
  const out: ComarkNode[] = []
  let inline: ComarkNode[] = []

  /** Ends the current run, as a paragraph unless it is only whitespace. */
  const flushInlineRun = () => {
    if (inline.some(node => typeof node !== 'string' || node.trim() !== '')) {
      out.push(['p', {}, ...inline])
    }
    inline = []
  }

  for (const node of nodes) {
    if (isBlock(node)) {
      flushInlineRun()
      out.push(node)
    }
    else {
      inline.push(node)
    }
  }
  flushInlineRun()
  return out
}

/** Tells whether a lowered node is a block. */
function isBlock(node: ComarkNode): boolean {
  return typeof node !== 'string' && BLOCK_TAGS.has(node[0])
}

/**
 * Lowers the children of an element.
 *
 * A quote or list item holding a block gets paragraphs around its inline
 * runs; one holding only inline content stays tight.
 */
function lowerChildren(tag: string, children: ComarkNode[], ctx: LowerContext): ComarkNode[] {
  const lowered = children.flatMap(child => lowerNode(child, ctx))
  if ((tag === 'blockquote' || tag === 'li') && lowered.some(isBlock)) {
    return wrapInlineRuns(lowered)
  }
  return lowered
}

/**
 * Lowers one node to the nodes it is written as.
 *
 * - Raw HTML is CommonMark and stays, but for the tags the read page drops.
 * - An element comark would write as MDC gives way to its children.
 */
function lowerNode(node: ComarkNode, ctx: LowerContext): ComarkNode[] {
  if (typeof node === 'string') return [node]
  const [tag, props, ...children] = node
  // No tag: an HTML comment, processing instruction or CDATA.
  if (!tag || DROPPED_TAGS.has(tag)) return []
  if (isRawHtml(node)) return [[tag, props, ...lowerChildren(tag, children, ctx)]]
  switch (tag) {
    case DOC_LINK_TAG:
      return lowerDocLink(props, children, ctx)
    case CITATION_TAG:
      return lowerCitation(props, ctx)
    case 'mention':
      return [mentionText(props, children, ctx)]
    case 'callout':
      return [labelledQuote(calloutLabel(props.type), children, ctx)]
    case 'infobox':
      return [labelledQuote(stringProp(props.title), children, ctx)]
    case 'decision':
      return [lowerDecision(props, children, ctx)]
    case 'details':
      return [['p', {}, ['strong', {}, stringProp(props.summary) || 'Details']], ...lowerBlocks(children, ctx)]
    case 'image':
      return [lowerImage(props, ctx)]
    case 'attachment':
    case 'embed':
      return lowerFile(props, children, ctx)
  }
  if (COMPONENT_TAGS.has(tag)) {
    const title = stringProp(props.title)
    const body = lowerBlocks(children, ctx)
    return title ? [['p', {}, ['strong', {}, title]], ...body] : body
  }
  if (!Object.hasOwn(MARKDOWN_ELEMENTS, tag)) return lowerChildren(tag, children, ctx)
  return [[tag, markdownProps(tag, props), ...lowerChildren(tag, children, ctx)]]
}

/** Keeps the attributes comark writes in CommonMark or GFM syntax. */
function markdownProps(tag: string, props: ComarkProps): ComarkProps {
  const kept: ComarkProps = {}
  for (const name of MARKDOWN_ELEMENTS[tag] ?? []) {
    const value = props[name]
    if (value === undefined) continue
    if (name === 'class' && !TASK_LIST_CLASSES.has(String(value))) continue
    if (name === 'style' && !TABLE_CELL_ALIGNMENT.test(String(value))) continue
    kept[name] = value
  }
  return kept
}

/** Lowers `:doc[Label]{nid}`: a link where the reader may see the page, its words otherwise. */
function lowerDocLink(props: ComarkProps, children: ComarkNode[], ctx: LowerContext): ComarkNode[] {
  const target = docLinkTarget(props)
  const page = target ? ctx.pages[target.nid] : undefined
  const label = children.flatMap(child => lowerNode(child, ctx))
  if (!target || !page) return label
  const words = label.length > 0 ? label : [page.title]
  return [['a', { href: ctx.href({ nid: target.nid, path: page.path }, target.block) }, ...words]]
}

/** Lowers `:citation{…}` to a footnote reference, its target recorded once as a source. */
function lowerCitation(props: ComarkProps, ctx: LowerContext): ComarkNode[] {
  const target = citeTarget(props)
  if (!target) return []
  const key = citeKey(target)
  let source = ctx.sources.get(key)
  if (!source) {
    source = sourceOf(target, ctx)
    ctx.sources.set(key, source)
  }
  return [buildFootnoteReference(source.id)]
}

/** Builds the `sources` entry of one citation target, its id unique in the page. */
function sourceOf(target: CiteTarget, ctx: LowerContext): OkfSource {
  const taken = new Set([...ctx.sources.values()].map(source => source.id))
  if (target.kind === 'url') {
    const title = citeUrlTitle(target.url)
    return { id: uniqueId(footnoteLabel(title), taken), resource: target.url, title }
  }
  const page = ctx.pages[target.nid]
  const base = page ? footnoteLabel(page.path.split('/').filter(Boolean).at(-1) ?? '') : `node-${target.nid}`
  const id = uniqueId(target.block ? `${base}-${target.block}` : base, taken)
  if (!page) return { id, resource: ctx.href({ nid: target.nid, path: `/node/${target.nid}` }, target.block) }
  return { id, resource: ctx.href({ nid: target.nid, path: page.path }, target.block), title: page.title }
}

/** Turns text into a footnote label: no whitespace, no brackets. */
function footnoteLabel(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'source'
}

/** Returns `id`, or `id-2`, `id-3`, … when it is taken. */
function uniqueId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}-${n}`
  return candidate
}

/** Lowers `:mention{uid}` to the account's name. */
function mentionText(props: ComarkProps, children: ComarkNode[], ctx: LowerContext): string {
  const name = ctx.users[Number(props.uid)]
  if (name) return `@${name}`
  const words = collectText(children).trim()
  return words || '@unknown'
}

/** Returns the label of a callout type. */
function calloutLabel(type: unknown): string {
  const value = stringProp(type) || 'info'
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** Builds a quote that starts with a bold label. */
function labelledQuote(label: string, children: ComarkNode[], ctx: LowerContext): ComarkNode {
  const body = lowerBlocks(children, ctx)
  return ['blockquote', {}, ...(label ? [['p', {}, ['strong', {}, label]] as ComarkNode] : []), ...body]
}

/** Lowers a decision to a quote with its title, its facts, then its rationale. */
function lowerDecision(props: ComarkProps, children: ComarkNode[], ctx: LowerContext): ComarkNode {
  const title = stringProp(props.title)
  const owners = parseUserRefs(stringProp(props.owner)).map(uid => ctx.users[uid] ?? 'Unknown user')
  const facts = [
    `Status: ${stringProp(props.status) || 'proposed'}`,
    ...(stringProp(props.date) ? [`Date: ${stringProp(props.date)}`] : []),
    ...(owners.length > 0 ? [`Owner: ${owners.join(', ')}`] : []),
  ]
  const heading: ComarkNode = ['p', {}, ['strong', {}, title ? `Decision: ${title}` : 'Decision']]
  return ['blockquote', {}, heading, ['p', {}, facts.join(' · ')], ...lowerBlocks(children, ctx)]
}

/**
 * Lowers `:image{file|src}` to a markdown image, its alt text without a source.
 *
 * Inline: the block form gets its paragraph from {@link wrapInlineRuns}.
 */
function lowerImage(props: ComarkProps, ctx: LowerContext): ComarkNode {
  const file = ctx.files[stringProp(props.file)]
  const src = file?.url ?? stringProp(props.src)
  const alt = stringProp(props.alt)
  if (!src) return alt
  return ['img', { src, alt }]
}

/**
 * Lowers `:attachment` / `:embed` to a link to the file, then its description.
 *
 * - The label is the inline form's words, else the title or file name.
 * - Inline: the block form gets its paragraph from {@link wrapInlineRuns}.
 */
function lowerFile(props: ComarkProps, children: ComarkNode[], ctx: LowerContext): ComarkNode[] {
  const file = ctx.files[stringProp(props.file)]
  const label = children.flatMap(child => lowerNode(child, ctx))
  const words = label.length > 0 ? label : [stringProp(props.title) || file?.name || stringProp(props.name) || 'File']
  const link: ComarkNode[] = file ? [['a', { href: file.url }, ...words]] : words
  const description = stringProp(props.description)
  return description ? [...link, ` — ${description}`] : link
}

// ---------------------------------------------------------------------------
// Components kept: references resolved beside their ids
// ---------------------------------------------------------------------------

/** The attributes a reference gets written beside its id, by component. */
const RESOLVED_ATTRIBUTES: Record<string, readonly string[]> = {
  [DOC_LINK_TAG]: ['href', 'title'],
  mention: ['name'],
  image: ['src', 'name'],
  attachment: ['href', 'name'],
  embed: ['href', 'name'],
}

/** The suffix of the attribute naming the accounts of a `UserRefs` prop. */
const USER_REFS_NAME_SUFFIX = '-name'

/**
 * Writes what the references of a node point to beside their ids.
 *
 * - `:doc`: `href`; an empty label becomes the title, also written as `title`.
 * - `:mention`: `name`. A prop typed `UserRefs`, e.g. a decision's `owner`: `<prop>-name`.
 * - `:image{file}`: `src` and `name`. `:attachment`, `:embed`: `href` and `name`.
 * - A target the reader may not see keeps its id only.
 * - Values the body holds for these attributes are dropped: only resolved ones are written.
 */
function resolveNode(node: ComarkNode, ctx: LowerContext): ComarkNode {
  if (typeof node === 'string' || isRawHtml(node)) return node
  const [tag, props, ...children] = node
  const kept = withoutResolvedAttributes(tag, props)
  const resolvedChildren = children.map(child => resolveNode(child, ctx))
  if (tag === DOC_LINK_TAG) {
    return resolveDocLink(kept, resolvedChildren, ctx)
  }
  return [tag, { ...kept, ...resolvedAttributes(tag, kept, ctx) }, ...resolvedChildren]
}

/** Drops the attributes {@link resolveNode} writes; an external image keeps its `src`. */
function withoutResolvedAttributes(tag: string, props: ComarkProps): ComarkProps {
  const dropped = new Set(RESOLVED_ATTRIBUTES[tag] ?? [])
  if (tag === 'image' && !props.file) dropped.delete('src')
  for (const name of listUserRefsProps(tag)) dropped.add(name + USER_REFS_NAME_SUFFIX)
  return Object.fromEntries(Object.entries(props).filter(([name]) => !dropped.has(name)))
}

/** Resolves `:doc`: its `href`, and the title where its label is empty. */
function resolveDocLink(props: ComarkProps, children: ComarkNode[], ctx: LowerContext): ComarkNode {
  const target = docLinkTarget(props)
  const page = target ? ctx.pages[target.nid] : undefined
  if (!target || !page) return [DOC_LINK_TAG, props, ...children]
  const href = withoutBackslashes(ctx.href({ nid: target.nid, path: page.path }, target.block))
  if (collectText(children).trim() !== '') return [DOC_LINK_TAG, { ...props, href }, ...children]
  const title = withoutBackslashes(page.title)
  return [DOC_LINK_TAG, { ...props, href, title }, title]
}

/** The resolved attributes of a component other than `:doc`. */
function resolvedAttributes(tag: string, props: ComarkProps, ctx: LowerContext): Record<string, string> {
  const added: Record<string, string> = {}
  if (tag === 'mention') {
    const name = ctx.users[Number(props.uid)]
    if (name) added.name = withoutBackslashes(name)
  }
  const file = ctx.files[stringProp(props.file)]
  if (file && (tag === 'image' || tag === 'attachment' || tag === 'embed')) {
    added[tag === 'image' ? 'src' : 'href'] = withoutBackslashes(file.url)
    added.name = withoutBackslashes(file.name)
  }
  for (const prop of listUserRefsProps(tag)) {
    const names = parseUserRefs(stringProp(props[prop])).flatMap(uid => ctx.users[uid] ?? [])
    if (names.length > 0) added[prop + USER_REFS_NAME_SUFFIX] = withoutBackslashes(names.join(', '))
  }
  return added
}

/**
 * Strips `\` from a resolved value.
 *
 * comark's attribute writer escapes `"` but not `\`, so a `\` in a value lets it end the attribute.
 */
function withoutBackslashes(value: string): string {
  return value.replaceAll('\\', '')
}

/** The props of a component typed `UserRefs`. */
function listUserRefsProps(tag: string): string[] {
  const declaration = comarkComponentDeclarations[tag]
  if (!declaration) return []
  return Object.entries(declaration.props)
    .filter(([, prop]) => isUserRefsSchema(prop.schema))
    .map(([name]) => name)
}
