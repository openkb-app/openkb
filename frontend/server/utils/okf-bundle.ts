/**
 * A space or a page subtree as an OKF v0.3 bundle (§3, §8): a directory of
 * concept documents, zipped.
 *
 * - Files mirror the site: a page is at its site path, `<space>/<slug>.md`,
 *   under the slug of its space whatever its alias prefix ({@link okfPageFile}).
 *   A single `.okf.md` has the same path, so it links the same way.
 * - The bundle root is the space folder; its `index.md` carries the bundle
 *   metadata (§8.1) and the page tree.
 * - Every link to a page of the site is relative, whether the page is in the
 *   export or not. The origin of the site is in the frontmatter.
 * - The files the pages use are assets in the space folder's `files/` (§3.2),
 *   at their path below Drupal's private-file folder.
 */
import { posix } from 'node:path'
import { decode } from 'ufo'
import { stringify as stringifyYaml } from 'yaml'
import { strToU8, zipSync, type Zippable } from 'fflate'
import type { KbNavNode } from '#shared/utils/kb-outline'
import { pageFileSlug, UNSAFE_FILE_NAME_CHARS } from '#shared/utils/export-name'
import { BLOCK_ID_PREFIX } from '#shared/page-blocks'

/** The OKF version the bundle declares. */
export const OKF_VERSION = '0.3'

/** The frontmatter key of the site's origin, in the bundle index and every page. */
export const OKF_ORIGIN_KEY = 'x-openkb-origin'

/** The folder of the files the pages use, in the space folder. */
const FILES_FOLDER = 'files'

/** Concept names the spec reserves (§3.1), with any `-page` suffixes. */
const RESERVED_NAME = /^(index|log)(-page)*$/i

/** Top-level page names that would share the space folder's `files/`, with any `-page` suffixes. */
const RESERVED_TOP_LEVEL_NAME = /^files(-page)*$/i

/** A page of the bundle, in tree order. */
export interface OkfBundlePage {
  /** The page's path on the site, as links name it. */
  path: string
  title: string
  children: OkfBundlePage[]
}

/**
 * The spaces an OKF export files pages under.
 *
 * A page with a known space is filed under its slug; any other page at its
 * site path.
 */
export interface OkfFiling {
  /** The slug of every space the reader may read, by space UUID. */
  spaces: Map<string, string>
  /** The space slug of the pages of the exported page's space, by decoded path. */
  pages: Map<string, string>
}

/** What the bundle-root `index.md` carries. */
export interface OkfBundleMeta {
  title: string
  description?: string
  /** The origin of the site the pages are on. */
  origin: string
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
 * The file of a page in an OKF export: its site path, as a file path.
 *
 * - With `space`, the slug of the page's space: the space folder, then the
 *   alias after its first segment. A one-segment alias goes below it. An
 *   alias that starts with the slug keeps its path.
 * - A percent-encoded path has the file of its decoded one.
 * - Every segment a safe file name: {@link pageFileSlug}.
 * - A reserved last segment gets `-page`: `index` and `log` (§3.1), and a
 *   name that is one of them plus `-page`, so that no two pages share a file.
 * - A top-level page `files` gets `-page` the same way, with its subpages:
 *   `files/` holds the assets.
 */
export function okfPageFile(path: string, space?: string): string {
  const site = decode(path).split('/').filter(Boolean)
  const filed = space === undefined ? site : [space, ...site.slice(site.length > 1 ? 1 : 0)]
  const segments = filed.map(pageFileSlug)
  const topLevel = segments[1]
  if (topLevel !== undefined && RESERVED_TOP_LEVEL_NAME.test(topLevel)) {
    segments[1] = `${topLevel}-page`
  }
  const name = segments.pop() ?? 'page'
  const file = RESERVED_NAME.test(name) ? `${name}-page` : name
  return [...segments, `${file}.md`].join('/')
}

/** `name` without the `-page` a reserved name got ({@link okfPageFile}). */
function unreserved(name: string, reserved: RegExp): string {
  const stripped = name.replace(/-page$/i, '')
  return stripped !== name && reserved.test(stripped) ? stripped : name
}

/**
 * The site path of the page file a relative link names, from the page at
 * `from`: the inverse of {@link okfPageFile} for a page filed at its site path.
 *
 * - `space/page.md` is `/space/page`; `index-page.md` is the page `index`,
 *   `space/files-page/…` the top-level page `files` and below.
 * - `space/index.md` is the space `/space` ({@link okfSpaceIndexFile}).
 * - A `../` past the top stays at the top.
 */
export function okfSitePathOfLink(from: string, file: string): string {
  const dir = posix.dirname(`/${decode(from).split('/').filter(Boolean).join('/')}`)
  const segments = posix.join(dir, file).replace(/\.md$/i, '').split('/').filter(Boolean)
  if (segments.length === 2 && segments[1] === 'index') return `/${segments[0]}`
  if (segments[1] !== undefined) segments[1] = unreserved(segments[1], RESERVED_TOP_LEVEL_NAME)
  const name = unreserved(segments.pop() ?? '', RESERVED_NAME)
  return `/${[...segments, name].join('/')}`
}

/** The bundle-root `index.md` of a space: in the folder of its slug. */
export function okfSpaceIndexFile(slug: string): string {
  return `${pageFileSlug(slug)}/index.md`
}

/**
 * The link from the file `from` to the file `to`, relative (§6).
 *
 * No block anchor: the documents carry no block ids.
 */
export function bundleHref(from: string, to: string): string {
  const href = posix.relative(posix.dirname(from), to)
  return href.startsWith('.') ? href : `./${href}`
}

/** The file of a page in an export: by its space's UUID, else by its path. */
export function okfFiledPageFile(filing: OkfFiling, page: { path: string, space?: string }): string {
  const space = page.space ? filing.spaces.get(page.space) : filing.pages.get(decode(page.path))
  return okfPageFile(page.path, space)
}

/**
 * Two pages that share a file, with the file; null when each page has its own.
 *
 * - `files` maps each page path to its file.
 * - Case is ignored: macOS and Windows file systems ignore it.
 */
export function okfSharedPageFile(files: Map<string, string>): { pages: [string, string], file: string } | null {
  const pageOfFile = new Map<string, string>()
  for (const [path, file] of files) {
    const key = file.toLowerCase()
    const other = pageOfFile.get(key)
    if (other !== undefined) {
      return { pages: [other, path], file }
    }
    pageOfFile.set(key, path)
  }
  return null
}

/** The link target of a page, from the export file `from`. */
export function okfPageHref(from: string, filing: OkfFiling): (page: { path: string, space?: string }) => string {
  return page => bundleHref(from, okfFiledPageFile(filing, page))
}

/**
 * Rewrites the target of a Markdown link in the export file `from`.
 *
 * - A page of `filing.pages`: relative to its file.
 * - A path of a space, or the site's own URL of one: relative to its file.
 *   `/<space>` is the space's `index.md`.
 * - Any other path of the site: an absolute URL.
 * - Anything else stays.
 * - A block anchor is dropped: the documents carry no block ids.
 */
export function okfLinkHref(
  from: string,
  origin: string,
  filing: OkfFiling,
): (href: string) => string {
  const slugs = new Set(filing.spaces.values())
  return (href) => {
    const local = sitePath(href, origin)
    if (local === null) {
      return href
    }
    // No query string: a page file has none.
    const match = local.match(/^([^?#]*)(#.*)?$/)
    const path = match?.[1] ?? ''
    const segments = path.split('/').filter(Boolean)
    const pagePath = decode(`/${segments.join('/')}`)
    const space = filing.pages.get(pagePath)
    if (!match || (space === undefined && !slugs.has(segments[0] ?? ''))) {
      return origin + local
    }
    let target = okfPageFile(pagePath, space)
    if (space === undefined && segments.length === 1) {
      target = okfSpaceIndexFile(segments[0]!)
    }
    const anchor = match[2] ?? ''
    const keptAnchor = anchor.startsWith(`#${BLOCK_ID_PREFIX}`) ? '' : anchor
    return bundleHref(from, target) + keptAnchor
  }
}

/** The site path a link target names, its own URL included; null for any other target. */
function sitePath(href: string, origin: string): string | null {
  if (href === origin) {
    return '/'
  }
  const local = href.startsWith(`${origin}/`) ? href.slice(origin.length) : href
  if (!local.startsWith('/') || local.startsWith('//')) {
    return null
  }
  return local
}

/**
 * The bundle-root `index.md`: the bundle metadata and the page tree, as a
 * nested list.
 *
 * - Entries carry the page's description, where it has one.
 * - `x-openkb-origin`: the site the pages are on.
 */
export function bundleIndex(
  file: string,
  space: string,
  pages: OkfBundlePage[],
  descriptions: Map<string, string>,
  meta: OkfBundleMeta,
): string {
  const frontmatter = stringifyYaml({
    okf_version: OKF_VERSION,
    title: meta.title,
    ...(meta.description ? { description: meta.description } : {}),
    [OKF_ORIGIN_KEY]: meta.origin,
  }, { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN', lineWidth: 0 })
  return `---\n${frontmatter}---\n\n# ${oneLine(meta.title)}\n\n${indexEntries(file, space, pages, '', descriptions).join('\n')}\n`
}

/** The index entries of a tree level and the levels below it (§8). */
function indexEntries(
  file: string,
  space: string,
  pages: OkfBundlePage[],
  indent: string,
  descriptions: Map<string, string>,
): string[] {
  return pages.flatMap((page) => {
    const href = bundleHref(file, okfPageFile(page.path, space))
    const description = descriptions.get(page.path)
    const entry = `${indent}* [${escapeLinkText(page.title)}](${encodeURI(href)})`
    return [
      description ? `${entry} - ${oneLine(description)}` : entry,
      ...indexEntries(file, space, page.children, `${indent}  `, descriptions),
    ]
  })
}

/** Escapes what would end a link text early. */
function escapeLinkText(text: string): string {
  return oneLine(text).replace(/[[\]\\]/g, match => `\\${match}`)
}

/** Text on one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * The bundle file of a page file of the space `space`, from its path below
 * Drupal's private-file folder, e.g. `images/2026-12/photo.png` →
 * `<space>/files/images/2026-12/photo.png`.
 *
 * - Every name a safe file name: characters but word characters, `.` and `-`
 *   become `-`, so no `\` or `..` leaves the folder.
 * - A `.md` file gets `.txt` added: it is no concept.
 * - A name starting with `.` gets `_` in front: dot files are no part of a bundle (§3.2).
 * - `taken` holds the files given out; a renamed file that would clash gets `-2`, `-3`, ….
 */
export function bundleAssetFile(space: string, storedPath: string, taken: Set<string>): string {
  const segments = storedPath.split('/').filter(segment => segment !== '').map(assetName)
  const file = [pageFileSlug(space), FILES_FOLDER, ...segments].join('/')
  let unique = file
  for (let count = 2; taken.has(unique.toLowerCase()); count++) {
    unique = file.replace(/(\.[^./]*)?$/, `-${count}$1`)
  }
  taken.add(unique.toLowerCase())
  return unique
}

/** A file or folder name as an asset name. */
function assetName(name: string): string {
  const safe = name.replace(UNSAFE_FILE_NAME_CHARS, '-')
  const visible = safe.startsWith('.') ? `_${safe}` : safe
  return /\.md$/i.test(visible) ? `${visible}.txt` : visible
}

/**
 * The link from the file `from` to the file `to`, relative and
 * percent-encoded (§6): every character but unreserved ones and `/`.
 */
export function encodedBundleHref(from: string, to: string): string {
  return bundleHref(from, to)
    .split('/')
    .map(percentEncodeSegment)
    .join('/')
}

/**
 * A link target as the Markdown parser holds it: valid `%XX` escapes kept, a
 * stray `%` and every other character outside URI syntax percent-encoded.
 */
export function parsedHref(written: string): string {
  return written
    .replace(/%(?![\da-f]{2})/gi, '%25')
    .replace(/[^%]+/g, part => encodeURI(part))
}

/** A site path as a Markdown link target the serializer writes bare: parentheses encoded, too. */
export function encodedSitePath(path: string): string {
  return parsedHref(path).replace(/[()]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** A path segment percent-encoded: every character but unreserved ones (§6). */
function percentEncodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

/**
 * The bundle files as a ZIP, at their paths.
 *
 * Pages are deflated; `assets` are stored as they are, since images and PDFs
 * are compressed already.
 */
export function zipBundle(files: Record<string, string>, assets: Record<string, Uint8Array> = {}): Uint8Array {
  const entries: Zippable = {}
  for (const [file, content] of Object.entries(files)) {
    entries[file] = strToU8(content)
  }
  for (const [file, bytes] of Object.entries(assets)) {
    entries[file] = [bytes, { level: 0 }]
  }
  return zipSync(entries)
}
