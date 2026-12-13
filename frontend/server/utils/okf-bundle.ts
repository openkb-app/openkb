/**
 * A space or a page subtree as an OKF v0.3 bundle (§3, §8): a directory of
 * concept documents, zipped.
 *
 * - A page is `<slug>.md`. A page with subpages also gets the folder `<slug>/`,
 *   which holds the subpages and an `index.md` listing them.
 * - The bundle-root `index.md` carries the bundle metadata (§8.1).
 * - `index` and `log` are reserved names (§3.1): such a page is `<slug>-page.md`.
 */
import { posix } from 'node:path'
import { stringify as stringifyYaml } from 'yaml'
import { strToU8, zipSync } from 'fflate'
import type { KbNavNode } from '#shared/utils/kb-outline'
import { pageFileSlug } from '#shared/utils/export-name'

/** The OKF version the bundle declares. */
export const OKF_VERSION = '0.3'

/** Concept names the spec reserves (§3.1). */
const RESERVED_NAMES = new Set(['index', 'log'])

/** A page of the bundle, in tree order. */
export interface OkfBundlePage {
  /** The page's path on the site, as links name it. */
  path: string
  title: string
  children: OkfBundlePage[]
}

/** What the bundle-root `index.md` carries. */
export interface OkfBundleMeta {
  title: string
  description?: string
}

/**
 * The published pages of a tree.
 *
 * An unpublished page is left out; its subpages take its place.
 */
export function publishedPages(nodes: KbNavNode[]): OkfBundlePage[] {
  const pages: OkfBundlePage[] = []
  for (const node of nodes) {
    const children = publishedPages(node.children)
    if (node.draft) {
      pages.push(...children)
    }
    else {
      pages.push({ path: node.path, title: node.title, children })
    }
  }
  return pages
}

/** The subtree of the page at `path`, or null if the tree has no such page. */
export function findPage(pages: OkfBundlePage[], path: string): OkfBundlePage | null {
  for (const page of pages) {
    if (page.path === path) {
      return page
    }
    const below = findPage(page.children, path)
    if (below) {
      return below
    }
  }
  return null
}

/**
 * The bundle file of every page, by site path.
 *
 * Names are unique per folder, ignoring case: a repeated name gets `-2`, `-3`, ….
 */
export function bundleLayout(pages: OkfBundlePage[], folder = ''): Map<string, string> {
  const layout = new Map<string, string>()
  const taken = new Set<string>()
  for (const page of pages) {
    const name = uniqueName(conceptName(page.path), taken)
    layout.set(page.path, `${folder}${name}.md`)
    for (const [path, file] of bundleLayout(page.children, `${folder}${name}/`)) {
      layout.set(path, file)
    }
  }
  return layout
}

/** The page's file name, without `.md`: its slug, not a reserved name. */
function conceptName(path: string): string {
  const slug = pageFileSlug(path)
  return RESERVED_NAMES.has(slug.toLowerCase()) ? `${slug}-page` : slug
}

/** `name`, or `name-2`, `name-3`, … when taken; marks the answer as taken. */
function uniqueName(name: string, taken: Set<string>): string {
  let unique = name
  for (let count = 2; taken.has(unique.toLowerCase()); count++) {
    unique = `${name}-${count}`
  }
  taken.add(unique.toLowerCase())
  return unique
}

/**
 * The link from the bundle file `from` to the bundle file `to`, relative (§6).
 *
 * No block anchor: the documents carry no block ids.
 */
export function bundleHref(from: string, to: string): string {
  const href = posix.relative(posix.dirname(from), to)
  return href.startsWith('.') ? href : `./${href}`
}

/**
 * The link target of a page from the bundle file `from`.
 *
 * A page in the bundle: its relative path. Any other page: its absolute URL.
 */
export function bundlePageHref(
  layout: Map<string, string>,
  from: string,
  origin: string,
): (page: { path: string }, block: string | null) => string {
  return (page, block) => {
    const file = layout.get(page.path)
    return file ? bundleHref(from, file) : absolutePageUrl(origin, page.path, block)
  }
}

/** The absolute URL of a page, or of one block of it. */
export function absolutePageUrl(origin: string, path: string, block: string | null): string {
  return `${origin}${path}${block ? `#${block}` : ''}`
}

/**
 * The `index.md` files of the bundle: the root one with the bundle metadata,
 * one without frontmatter in every folder of subpages.
 *
 * Entries carry the page's description, where it has one.
 */
export function bundleIndexes(
  pages: OkfBundlePage[],
  layout: Map<string, string>,
  descriptions: Map<string, string>,
  meta: OkfBundleMeta,
): Record<string, string> {
  const frontmatter = stringifyYaml({
    okf_version: OKF_VERSION,
    title: meta.title,
    ...(meta.description ? { description: meta.description } : {}),
  }, { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN', lineWidth: 0 })
  const indexes: Record<string, string> = {
    'index.md': `---\n${frontmatter}---\n\n${indexBody(meta.title, pages, 'index.md', layout, descriptions)}`,
  }
  const walk = (level: OkfBundlePage[]): void => {
    for (const page of level) {
      if (page.children.length === 0) {
        continue
      }
      const file = layout.get(page.path)!.replace(/\.md$/, '/index.md')
      indexes[file] = indexBody(page.title, page.children, file, layout, descriptions)
      walk(page.children)
    }
  }
  walk(pages)
  return indexes
}

/** One index section: a heading and an entry per page (§8). */
function indexBody(
  heading: string,
  pages: OkfBundlePage[],
  file: string,
  layout: Map<string, string>,
  descriptions: Map<string, string>,
): string {
  const entries = pages.map((page) => {
    const href = bundleHref(file, layout.get(page.path)!)
    const description = descriptions.get(page.path)
    const entry = `* [${escapeLinkText(page.title)}](${encodeURI(href)})`
    return description ? `${entry} - ${oneLine(description)}` : entry
  })
  return `# ${oneLine(heading)}\n\n${entries.join('\n')}\n`
}

/** Escapes what would end a link text early. */
function escapeLinkText(text: string): string {
  return oneLine(text).replace(/[[\]\\]/g, match => `\\${match}`)
}

/** Text on one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The bundle files as a ZIP, inside the folder `root`. */
export function zipBundle(files: Record<string, string>, root: string): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  for (const [file, content] of Object.entries(files)) {
    entries[`${root}/${file}`] = strToU8(content)
  }
  return zipSync(entries)
}
