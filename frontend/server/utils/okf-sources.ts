/**
 * The `sources` of a page's OKF frontmatter (§5.1): the one key that depends
 * on the reader.
 *
 * Drupal sends the other keys as the CE page's `frontmatter` prop
 * (`\Drupal\openkb_workflow\OkfFrontmatter`). Every read that writes OKF
 * frontmatter adds `sources` here, from the citations it resolved for the
 * reader.
 */
import { DROPPED_TAGS, collectCiteNids, parseComark, type ComarkNode } from '#shared/utils/comark-tree'
import { CITATION_TAG, citeKey, citeTarget, citeUrlTitle, type CiteTarget } from '#shared/utils/citations'

/** One `sources` entry. */
export interface OkfSource {
  id: string
  resource: string
  title?: string
}

/** A cited page the reader may see. */
export interface SourcePage {
  title: string
  path: string
}

/** The cited pages the reader may see, by nid; absent nids are not readable. */
export type SourcePages = Record<number, SourcePage>

/**
 * Returns Drupal's frontmatter keys with `sources` as the last key.
 *
 * - `frontmatter` is the CE page's prop: a JSON object as a string.
 * - Without sources, the keys are returned as they are.
 */
export function okfFrontmatterWithSources(frontmatter: unknown, sources: OkfSource[]): Record<string, unknown> {
  const keys = parseFrontmatterProp(frontmatter)
  if (sources.length === 0) {
    return keys
  }
  return { ...keys, sources }
}

/**
 * Parses the CE page's `frontmatter` prop.
 *
 * - An absent or broken prop is empty.
 * - A prop without `type` or `title` is logged: Drupal always sends both.
 */
function parseFrontmatterProp(frontmatter: unknown): Record<string, unknown> {
  const keys = frontmatterObject(frontmatter)
  if (!('type' in keys) || !('title' in keys)) {
    console.error('[okf] the CE page\'s frontmatter prop lacks type or title:', frontmatter)
  }
  return keys
}

/** The prop as an object; empty when it is not a JSON object. */
function frontmatterObject(frontmatter: unknown): Record<string, unknown> {
  if (typeof frontmatter !== 'string') {
    return {}
  }
  let keys: unknown
  try {
    keys = JSON.parse(frontmatter)
  }
  catch {
    return {}
  }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return {}
  }
  return keys as Record<string, unknown>
}

/** Returns the `sources` of a stored body, resolving the cited pages it names. */
export async function bodySources(
  body: string,
  resolvePages: (nids: number[]) => Promise<SourcePages>,
  origin: string,
): Promise<OkfSource[]> {
  // Most bodies cite nothing: those are not parsed.
  if (!body.includes(`:${CITATION_TAG}`)) return []
  const tree = await parseComark(body, { headingIds: false })
  const nids = collectCiteNids(tree)
  const pages = nids.length > 0 ? await resolvePages(nids) : {}
  return collectSources(tree, pages, origin)
}

/** Returns the sources of a parsed tree: one entry per citation target, in order of first citation. */
export function collectSources(tree: ComarkNode[], pages: SourcePages, origin: string): OkfSource[] {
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
  return [...sources.values()]
}

/** Builds the `sources` entry of one citation target, its id unique in the page. */
function sourceOf(target: CiteTarget, pages: SourcePages, origin: string, sources: Map<string, OkfSource>): OkfSource {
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
  const label = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return label || 'source'
}

/** Returns `id`, or `id-2`, `id-3`, … when it is taken. */
function uniqueId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}-${n}`
  return candidate
}
