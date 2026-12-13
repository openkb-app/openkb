import { createError, setResponseHeaders, type H3Event } from 'h3'
import { useNitroApp } from 'nitropack/runtime'
import { decode } from 'ufo'
import { drupalBaseUrl, fetchCePage, fetchFrontmatterSpecs, publicDrupalBaseUrl } from './drupal'
import { forwardedAuthHeaders } from './actor'
import { exportRenderHeaders } from './export-render'
import { fetchUpstream } from './upstream'
import { buildPrintHtml, EXPORT_CSP } from './print-html'
import { fetchAccountNames } from './account-names'
import { resolveDocNids } from './doc-links'
import { resolveFileUuids } from './files'
import { decodePageEntities } from './comark-entities'
import { pageChangedSeconds, pageFrontmatter, pageMarkdown, projectFields } from './frontmatter'
import { exportOkfBody, type OkfResolvers } from './okf'
import {
  bundleIndex,
  findPage,
  OKF_ORIGIN_KEY,
  okfLinkHref,
  okfPageFile,
  okfPageHref,
  okfSpaceIndexFile,
  publishedPages,
  zipBundle,
  type OkfBundleMeta,
  type OkfBundlePage,
} from './okf-bundle'
import { listSpaceNavigation, readSpace } from './spaces'
import { publicOrigin } from './public-origin'
import { mapCeFieldValues, type FieldSpec } from '#shared/entity-fields'
import { descriptionText } from '#shared/utils/kb-spaces'
import { parseBlockMeta } from '#shared/page-blocks'
import { docLinkHref } from '#shared/utils/doc-links'
import { pageExportFileName } from '#shared/utils/export-name'
import type { CePageRead, PageVersion } from './drupal'

/** How long the page files of one export may take to download, together. */
const FILES_TIMEOUT_MS = 60_000

/** How many pages a bundle export reads and converts at once. */
const PAGES_AT_ONCE = 4

/** The most pages one bundle export holds; more answers 413. */
const BUNDLE_MAX_PAGES = 1000

/** How long one bundle export may take; longer answers 504. */
const BUNDLE_TIMEOUT_MS = 120_000

/**
 * The print HTML of the page at `path` (OKB-541), as a download.
 *
 * Access is the `.md` route's: the published page for whoever may read it,
 * the working copy for whoever may edit it (403 otherwise). The page is the
 * read page as this server renders it for the caller.
 */
export async function exportPageHtml(event: H3Event, path: string, version: PageVersion): Promise<string> {
  const found = await fetchCePage(event, path)
  if (!found) {
    throw createError({ statusCode: 404, statusMessage: 'Page not found' })
  }
  if (version === 'working-copy' && !found.canEdit) {
    throw createError({ statusCode: 403, statusMessage: 'Not allowed to read the working copy' })
  }

  // A forward draft is read on its own route; without one the working copy is the page.
  let renderPath = found.page.path
  if (version === 'working-copy' && found.hasDraft) {
    renderPath = `/node/${found.page.nid}/latest`
  }
  const origin = publicOrigin(event)
  const filesDeadline = AbortSignal.timeout(FILES_TIMEOUT_MS)
  const html = await buildPrintHtml({
    html: await renderReadPage(event, renderPath),
    pageUrl: origin + found.page.path,
    fetchAsset: fetchOwnAsset,
    fetchFile: url => fetchPageFileAsReader(event, url, filesDeadline),
  })

  setResponseHeaders(event, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': `attachment; filename="${pageExportFileName(decode(found.page.path), 'html')}"`,
    'Content-Security-Policy': EXPORT_CSP,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  return html
}

/**
 * The published page at `path` as the Markdown export: `.okf.md` without
 * block ids, `.openkb.md` with them (./okf.ts).
 *
 * Access is the `.md` route's; references resolve under the caller's carrier.
 */
export async function exportPageMarkdown(event: H3Event, path: string, blockIds: boolean): Promise<string> {
  const found = await fetchCePage(event, path)
  if (!found) {
    throw createError({ statusCode: 404, statusMessage: 'Page not found' })
  }
  const specs = await fetchFrontmatterSpecs(event)
  const format: MarkdownFormat = blockIds ? { blockIds } : { blockIds, spaces: await readableSpaceSlugs(event) }
  const { document } = await exportMarkdownOfPage(event, found, specs, format)
  return document
}

/**
 * How a Markdown export is written.
 *
 * - `.openkb.md`: block ids kept; page links are site paths.
 * - `.okf.md`: no block ids; page links are relative paths ({@link okfPageFile}),
 *   a link is a page link when it names one of `spaces`.
 */
type MarkdownFormat = { blockIds: true } | { blockIds: false, spaces: Set<string> }

/** The slugs of the spaces the caller may read. */
async function readableSpaceSlugs(event: H3Event): Promise<Set<string>> {
  return new Set((await listSpaceNavigation(event)).map(space => space.slug))
}

/** The lookups of a body's pages, users and files, under the caller's carrier. */
export function pageReferenceResolvers(auth: Record<string, string>): Omit<OkfResolvers, 'href' | 'origin'> {
  return {
    pages: nids => resolveDocNids(auth, nids),
    users: async uids => Object.fromEntries(await fetchAccountNames(uids, run => run(auth))),
    files: uuids => resolveFileUuids(auth, uuids),
  }
}

/**
 * A space, or the page at `path` with its subpages, as an OKF bundle in a ZIP
 * (OKB-779), a download.
 *
 * - `path` is a space slug, or a page path inside a space.
 * - Holds the published pages the caller may read, at their site paths
 *   (./okf-bundle.ts). The ZIP holds the space folder.
 */
export async function exportBundleOkf(event: H3Event, path: string): Promise<Uint8Array> {
  const scope = await okfBundleScope(event, path)
  if (!scope) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  const paths = treePaths(scope.roots)
  if (paths.length > BUNDLE_MAX_PAGES) {
    throw createError({ statusCode: 413, statusMessage: `A bundle holds at most ${BUNDLE_MAX_PAGES} pages` })
  }
  const deadline = Date.now() + BUNDLE_TIMEOUT_MS

  const reads = new Map<string, CePageRead>()
  await inBatches(paths, deadline, async (pagePath) => {
    const found = await fetchCePage(event, pagePath)
    if (found) {
      reads.set(pagePath, found)
    }
  })
  const roots = pagesWithRead(scope.roots, reads)
  const specs = await fetchFrontmatterSpecs(event)
  const format: MarkdownFormat = { blockIds: false, spaces: await readableSpaceSlugs(event) }
  const files: Record<string, string> = {}
  const descriptions = new Map<string, string>()
  await inBatches(treePaths(roots), deadline, async (pagePath) => {
    const { document, description } = await exportMarkdownOfPage(event, reads.get(pagePath)!, specs, format)
    files[okfPageFile(pagePath)] = document
    if (description) {
      descriptions.set(pagePath, description)
    }
  })
  const index = okfSpaceIndexFile(scope.space)
  files[index] = bundleIndex(index, roots, descriptions, { ...scope.meta, origin: publicOrigin(event) })

  setResponseHeaders(event, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${pageExportFileName(path, 'okf.zip')}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  return zipBundle(files)
}

/**
 * The published pages an OKF bundle of `path` starts from, its own path, its
 * space's slug and its title.
 *
 * - `path` is a space slug, or a page path inside a space.
 * - Null when the caller sees no such space or published page.
 */
export async function okfBundleScope(event: H3Event, path: string): Promise<{ path: string, space: string, roots: OkfBundlePage[], meta: Omit<OkfBundleMeta, 'origin'> } | null> {
  const slug = path.split('/')[0]!
  const space = await readSpace(event, slug)
  if (!space) {
    return null
  }
  const roots = publishedPages(space.tree)
  if (path === slug) {
    return { path: `/${space.slug}`, space: space.slug, roots, meta: { title: space.name, description: descriptionText(space.description) || undefined } }
  }
  const page = findPage(roots, `/${path}`)
  if (!page) {
    return null
  }
  return { path: page.path, space: space.slug, roots: [page], meta: { title: page.title } }
}

/** The paths of every page of the tree, in tree order. */
function treePaths(pages: OkfBundlePage[]): string[] {
  return pages.flatMap(page => [page.path, ...treePaths(page.children)])
}

/**
 * Runs `work` on every item, {@link PAGES_AT_ONCE} at a time.
 *
 * Answers 504 when `deadline` passes before a batch starts.
 */
async function inBatches<T>(items: T[], deadline: number, work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += PAGES_AT_ONCE) {
    if (Date.now() > deadline) {
      throw createError({ statusCode: 504, statusMessage: 'The export took too long' })
    }
    await Promise.all(items.slice(start, start + PAGES_AT_ONCE).map(work))
  }
}

/** The tree without the pages that have no read; their subpages take their place. */
function pagesWithRead(pages: OkfBundlePage[], reads: Map<string, CePageRead>): OkfBundlePage[] {
  return pages.flatMap((page) => {
    const children = pagesWithRead(page.children, reads)
    return reads.has(page.path) ? [{ ...page, children }] : children
  })
}

/**
 * Builds the Markdown export of a page read off the CE API, with its description.
 *
 * - Links, citations, files and names resolve under the caller's carrier.
 * - `.okf.md`: the origin of the site is in the frontmatter, as `x-openkb-origin`.
 */
async function exportMarkdownOfPage(
  event: H3Event,
  found: CePageRead,
  specs: FieldSpec[],
  format: MarkdownFormat,
): Promise<{ document: string, description: string | null }> {
  const { page, props } = found
  const origin = publicOrigin(event)
  const file = okfPageFile(page.path)
  const links: Pick<OkfResolvers, 'href' | 'link'> = format.blockIds
    ? { href: (target, block) => docLinkHref(target.nid, target.path, block) }
    : { href: okfPageHref(file), link: okfLinkHref(file, origin, format.spaces) }
  const { markdown, sources } = await exportOkfBody(decodePageEntities(page.body), {
    ...pageReferenceResolvers(forwardedAuthHeaders(event)),
    ...links,
    origin,
  }, { blockIds: format.blockIds })
  const frontmatter = pageFrontmatter({
    title: page.title,
    fields: projectFields(specs, mapCeFieldValues(specs, props)),
    moderationState: typeof props.moderationState === 'string' ? props.moderationState : null,
    blockMeta: parseBlockMeta(page.blockMeta),
    names: page.blockMetaNames,
    changed: pageChangedSeconds(props.changed),
    sources,
  })
  if (!format.blockIds) {
    frontmatter[OKF_ORIGIN_KEY] = origin
  }
  const description = frontmatter.description
  return {
    document: pageMarkdown(frontmatter, markdown ? `${markdown}\n` : ''),
    description: typeof description === 'string' ? description : null,
  }
}

/** The read page at `path` as this server renders it for the caller. */
async function renderReadPage(event: H3Event, path: string): Promise<string> {
  const response = await event.fetch(path, {
    headers: { ...exportRenderHeaders(), Accept: 'text/html' },
    redirect: 'manual',
  })
  if (response.status !== 200) {
    console.error(`[page-export] render of the read page answered ${response.status}`)
    const refused = response.status === 403 || response.status === 404
    throw createError({ statusCode: refused ? response.status : 503, statusMessage: 'Page unavailable' })
  }
  return response.text()
}

/**
 * One of this app's stylesheets or fonts, fetched without the caller's
 * credentials.
 *
 * - Built server: in process, from Nitro's public assets.
 * - `nuxt dev`: over HTTP to this server; Vite serves them, outside Nitro.
 */
function fetchOwnAsset(path: string): Promise<Response> {
  const init = { headers: { 'Accept': 'text/css,*/*', 'Accept-Encoding': 'identity' } }
  if (!import.meta.dev) {
    return useNitroApp().localFetch(path, init)
  }
  const port = process.env.NITRO_PORT || process.env.NUXT_PORT || process.env.PORT || '3000'
  return fetch(`http://127.0.0.1:${port}${path}`, init)
}

/**
 * A page file from Drupal's private-file route, as the caller may download it;
 * null for any other URL, which the export never fetches.
 */
async function fetchPageFileAsReader(event: H3Event, url: string, deadline: AbortSignal): Promise<Response | null> {
  const prefix = `${publicDrupalBaseUrl()}/system/files/`
  if (!url.startsWith(prefix)) {
    return null
  }
  const path = url.slice(publicDrupalBaseUrl().length)
  return fetchUpstream(`${drupalBaseUrl()}${path}`, {
    headers: forwardedAuthHeaders(event),
    redirect: 'manual',
    signal: deadline,
  })
}
