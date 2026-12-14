/**
 * The body of the Markdown export of a page (`.okf.md`, `.openkb.md`).
 *
 * - Components stay: OKF §4.2 asks for standard Markdown, which the standard
 *   elements are written as; a component is our own syntax beside it.
 * - A page link is a Markdown link, so any viewer follows it; `updateBlocks`
 *   writes it back as a page link (./written-refs.ts).
 * - Each reference keeps its id and gets what it points to beside it, as
 *   resolved for the reader (see {@link resolveNode}).
 * - With {@link ExportOptions.blockIds} off, the block ids and their
 *   `::block` wrappers are dropped; nothing else differs.
 * - The frontmatter is ./frontmatter.ts's; the `x-` prefix of its own keys is
 *   our convention, OKF §4.1 allows any keys.
 *
 * Whatever needs Drupal comes in through {@link OkfResolvers}.
 */
import { renderComarkNodesToMarkdown } from '#shared/comark/markdown-engine'
import { BLOCK_WRAPPER_TAG, isRawHtml } from '#shared/comark/pm-mapper'
import { escapeBareBraces, renderHandlers } from '#shared/comark/render-handlers'
import { comarkComponentDeclarations } from '#shared/utils/comark-components'
import {
  DROPPED_TAGS,
  collectCiteNids,
  collectDocNids,
  collectFileUuids,
  collectMentionUids,
  collectText,
  collectUserRefUids,
  parseComark,
  type ComarkNode,
  type ComarkProps,
} from '#shared/utils/comark-tree'
import { DOC_LINK_TAG, docLinkTarget } from '#shared/utils/doc-links'
import { CITATION_TAG, citeKey, citeTarget, citeUrlTitle, type CiteTarget } from '#shared/utils/citations'
import { isUserRefsSchema, parseUserRefs } from '#shared/utils/comark-prop-types'
import { BLOCK_ID_PREFIX } from '#shared/page-blocks'

/** A page as the resolvers answer it. */
export interface OkfPageRef {
  title: string
  path: string
  /** The UUID of the page's space. */
  space?: string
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
  /** The link target of a page, or of one block of it, in the body. */
  href: (page: { nid: number, path: string, space?: string }, block: string | null) => string
  /** The target a Markdown link is written with; absent: as stored. */
  link?: (href: string) => string
  /** The origin a `sources` entry's absolute URL starts with. */
  origin: string
}

/** One `sources` entry (§5.1). */
export interface OkfSource {
  id: string
  resource: string
  title?: string
}

/** The exported body, and the sources its citations name. */
export interface OkfBody {
  markdown: string
  sources: OkfSource[]
}

/** How a body is exported. */
export interface ExportOptions {
  /** Whether the block ids stay: `.openkb.md` keeps them, `.okf.md` drops them. */
  blockIds: boolean
}

/** What the export works with: every reference resolved up front. */
interface ResolveContext {
  pages: Record<number, OkfPageRef>
  users: Record<number, string>
  files: Record<string, OkfFileRef>
  href: OkfResolvers['href']
  link: OkfResolvers['link']
}

/** Exports a stored body: components kept, references resolved. */
export async function exportOkfBody(body: string, resolvers: OkfResolvers, options: ExportOptions): Promise<OkfBody> {
  // `::block` wrappers kept: they are how a list or table carries its block id.
  const tree = await parseComark(body, { headingIds: false, dissolveBlocks: false })
  const nids = new Set([...collectDocNids(tree), ...collectCiteNids(tree)])
  const uids = new Set([...collectMentionUids(tree), ...collectUserRefUids(tree)])
  const [pages, users, files] = await Promise.all([
    resolvers.pages([...nids]),
    resolvers.users([...uids]),
    resolvers.files(collectFileUuids(tree)),
  ])
  const ctx: ResolveContext = { pages, users, files, href: resolvers.href, link: resolvers.link }
  const resolved = tree.map(node => resolveNode(node, ctx))
  const nodes = escapeBareBraces(options.blockIds ? resolved : resolved.flatMap(dropBlockIds))
  return {
    markdown: await renderComarkNodesToMarkdown(nodes, renderHandlers),
    sources: [...collectSources(tree, pages, resolvers.origin).values()],
  }
}

/** Drops the block ids of a node and its children, and unwraps a `::block` wrapper. */
function dropBlockIds(node: ComarkNode): ComarkNode[] {
  if (typeof node === 'string' || isRawHtml(node)) return [node]
  const [tag, props, ...children] = node
  const kept = children.flatMap(dropBlockIds)
  if (tag === BLOCK_WRAPPER_TAG) return kept
  const { id, ...rest } = props
  const isBlockId = typeof id === 'string' && id.startsWith(BLOCK_ID_PREFIX)
  return [[tag, isBlockId ? rest : props, ...kept]]
}

/** Returns a prop as a string; empty when it is none. */
function stringProp(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** Returns the `sources` (§5.1) of a stored body: one entry per citation target, in order of first citation. */
export async function pageSources(
  body: string,
  resolvers: Pick<OkfResolvers, 'pages' | 'origin'>,
): Promise<OkfSource[]> {
  // Most bodies cite nothing: those are not parsed.
  if (!body.includes(`:${CITATION_TAG}`)) return []
  const tree = await parseComark(body, { headingIds: false })
  const nids = collectCiteNids(tree)
  const pages = nids.length > 0 ? await resolvers.pages(nids) : {}
  return [...collectSources(tree, pages, resolvers.origin).values()]
}

/** Collects the sources of a tree, keyed by citation target, in order of first citation. */
function collectSources(tree: ComarkNode[], pages: Record<number, OkfPageRef>, origin: string): Map<string, OkfSource> {
  const sources = new Map<string, OkfSource>()

  /** Records the citations of one node and its children. */
  const collectNodeSources = (node: ComarkNode): void => {
    if (typeof node === 'string') return
    const [tag, props, ...children] = node
    if (!tag || DROPPED_TAGS.has(tag)) return
    if (tag !== CITATION_TAG) {
      children.forEach(collectNodeSources)
      return
    }
    const target = citeTarget(props)
    if (target && !sources.has(citeKey(target))) {
      sources.set(citeKey(target), sourceOf(target, pages, origin, sources))
    }
  }

  tree.forEach(collectNodeSources)
  return sources
}

/** Builds the `sources` entry of one citation target, its id unique in the page. */
function sourceOf(target: CiteTarget, pages: Record<number, OkfPageRef>, origin: string, sources: Map<string, OkfSource>): OkfSource {
  const taken = new Set([...sources.values()].map(source => source.id))
  if (target.kind === 'url') {
    const title = citeUrlTitle(target.url)
    return { id: uniqueId(sourceLabel(title), taken), resource: target.url, title }
  }
  const page = pages[target.nid]
  const base = page ? sourceLabel(page.path.split('/').filter(Boolean).at(-1) ?? '') : `node-${target.nid}`
  const id = uniqueId(target.block ? `${base}-${target.block}` : base, taken)
  const anchor = target.block ? `#${target.block}` : ''
  if (!page) return { id, resource: `${origin}/node/${target.nid}${anchor}` }
  return { id, resource: `${origin}${page.path}${anchor}`, title: page.title }
}

/** Turns text into a source id: no whitespace, no brackets. */
function sourceLabel(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '') || 'source'
}

/** Returns `id`, or `id-2`, `id-3`, … when it is taken. */
function uniqueId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}-${n}`
  return candidate
}

/** The attributes a reference gets written beside its id, by component. */
const RESOLVED_ATTRIBUTES: Record<string, readonly string[]> = {
  [DOC_LINK_TAG]: ['href', 'title'],
  [CITATION_TAG]: ['href', 'title'],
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
 * - `:doc`: a Markdown link to the page; an empty label becomes the title.
 * - `:citation` of a page: `href` and `title`.
 * - A Markdown link: the target `ctx.link` answers.
 * - `:mention`: `name`. A prop typed `UserRefs`, e.g. a decision's `owner`: `<prop>-name`.
 * - `:image{file}`: `src` and `name`. `:attachment`, `:embed`: `href` and `name`.
 * - A target the reader may not see keeps its id only.
 * - Values the body holds for these attributes are dropped: only resolved ones are written.
 */
function resolveNode(node: ComarkNode, ctx: ResolveContext): ComarkNode {
  if (typeof node === 'string' || isRawHtml(node)) return node
  const [tag, props, ...children] = node
  const kept = withoutResolvedAttributes(tag, props)
  const resolvedChildren = children.map(child => resolveNode(child, ctx))
  if (tag === DOC_LINK_TAG) {
    return resolveDocLink(kept, resolvedChildren, ctx)
  }
  if (tag === 'a' && ctx.link && typeof kept.href === 'string') {
    return [tag, { ...kept, href: ctx.link(kept.href) }, ...resolvedChildren]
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

/**
 * Writes `:doc` as a Markdown link: its label, or the page title where it has
 * none. A target the reader may not see keeps the `:doc` with its id.
 */
function resolveDocLink(props: ComarkProps, children: ComarkNode[], ctx: ResolveContext): ComarkNode {
  const target = docLinkTarget(props)
  const page = target ? ctx.pages[target.nid] : undefined
  if (!target || !page) return [DOC_LINK_TAG, props, ...children]
  const href = ctx.href({ nid: target.nid, path: page.path, space: page.space }, target.block)
  const words = collectText(children).trim() !== '' ? children : [page.title]
  return ['a', { href }, ...words]
}

/** The resolved attributes of a component other than `:doc`. */
function resolvedAttributes(tag: string, props: ComarkProps, ctx: ResolveContext): Record<string, string> {
  const added: Record<string, string> = {}
  const cited = tag === CITATION_TAG ? citeTarget(props) : null
  const citedPage = cited?.kind === 'doc' ? ctx.pages[cited.nid] : undefined
  if (cited?.kind === 'doc' && citedPage) {
    added.href = withoutBackslashes(ctx.href({ nid: cited.nid, path: citedPage.path, space: citedPage.space }, cited.block))
    added.title = withoutBackslashes(citedPage.title)
  }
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
