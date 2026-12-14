import { createError, setResponseHeaders, type H3Event } from 'h3'
import { useNitroApp } from 'nitropack/runtime'
import { decode } from 'ufo'
import { loggablePath } from '#shared/utils/loggable-path'
import { drupalBaseUrl, fetchCePage, fetchFrontmatterSpecs, publicDrupalBaseUrl } from './drupal'
import { forwardedAuthHeaders } from './actor'
import { exportRenderHeaders } from './export-render'
import { fetchUpstream } from './upstream'
import { buildPrintHtml, EXPORT_CSP } from './print-html'
import { fetchAccountNames } from './account-names'
import { resolveDocNidsWithSpace } from './doc-links'
import { resolveFileUuids } from './files'
import { decodePageEntities } from './comark-entities'
import { pageChangedSeconds, pageFrontmatter, pageMarkdown, projectFields } from './frontmatter'
import { exportOkfBody, type OkfFileRef, type OkfResolvers } from './okf'
import {
  bundleAssetFile,
  bundleIndex,
  encodedBundleHref,
  encodedSitePath,
  findPage,
  OKF_ORIGIN_KEY,
  okfFiledPageFile,
  okfLinkHref,
  okfPageFile,
  okfPageHref,
  okfSharedPageFile,
  okfSpaceIndexFile,
  publishedPages,
  zipBundle,
  type OkfBundleMeta,
  type OkfBundlePage,
  type OkfFiling,
} from './okf-bundle'
import { listSpaceNavigation, readSpace } from './spaces'
import { publicOrigin } from './public-origin'
import { mapCeFieldValues, type FieldSpec } from '#shared/entity-fields'
import { descriptionText } from '#shared/utils/kb-spaces'
import { parseBlockMeta } from '#shared/page-blocks'
import { docLinkHref } from '#shared/utils/doc-links'
import { pageExportFileName } from '#shared/utils/export-name'
import type { CePageRead, PageVersion } from './drupal'
import type { KbNavNode } from '#shared/utils/kb-outline'

/** How long the page files of one export may take to download, together. */
const FILES_TIMEOUT_MS = 60_000

/** How many pages a bundle export reads and converts at once. */
const PAGES_AT_ONCE = 4

/** The most pages one bundle export holds; more answers 413. */
const BUNDLE_MAX_PAGES = 1000

/** How long one bundle export may take; longer answers 504. */
const BUNDLE_TIMEOUT_MS = 120_000

/**
 * The most megabytes one bundle export holds, pages and files; more answers 413.
 *
 * - The ZIP is built in memory: about twice this at peak.
 * - Nothing bounds parallel builds, so this stays low.
 */
const BUNDLE_MAX_MB = 25

/** A page file a bundle holds. */
interface BundleAsset {
  /** Its bundle file. */
  file: string
  /** Its URL on Drupal's private-file route. */
  url: string
  /** Its size in bytes, as Drupal records it. */
  size: number
}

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
  const format: MarkdownFormat = blockIds ? { blockIds } : { blockIds, filing: await pageFiling(event, found) }
  const { document } = await exportMarkdownOfPage(event, found, specs, format)
  return document
}

/**
 * How a Markdown export is written.
 *
 * - `.openkb.md`: block ids kept; page links are site paths.
 * - `.okf.md`: no block ids; page links are relative paths, filed as
 *   `filing` says ({@link okfFiledPageFile}).
 */
type MarkdownFormat = { blockIds: true } | { blockIds: false, filing: OkfFiling }

/** The slug of every space the caller may read, by space UUID. */
export async function readableSpaces(event: H3Event): Promise<Map<string, string>> {
  return new Map((await listSpaceNavigation(event)).map(space => [space.id, space.slug]))
}

/** The pages of `tree` by decoded path, each filed under the space `slug`. */
function spacePages(slug: string, tree: KbNavNode[]): Map<string, string> {
  return new Map(treePaths(tree).map(path => [decode(path), slug]))
}

/** The filing of the single `.okf.md` of a page: the one of a bundle of its space. */
async function pageFiling(event: H3Event, found: CePageRead): Promise<OkfFiling> {
  const spaces = await readableSpaces(event)
  const slug = found.page.space ? spaces.get(found.page.space.id) : undefined
  if (slug === undefined) {
    return { spaces, pages: new Map() }
  }
  const space = await readSpace(event, slug)
  return { spaces, pages: spacePages(slug, space?.tree ?? []) }
}

/** The `.okf.md` file of a page read, filed as `filing` says. */
function okfFileOfRead(found: CePageRead, filing: OkfFiling): string {
  return okfFiledPageFile(filing, { path: found.page.path, space: found.page.space?.id })
}

/** The lookups of a body's pages, users and files, under the caller's carrier. */
export function pageReferenceResolvers(auth: Record<string, string>): Omit<OkfResolvers, 'href' | 'origin'> {
  return {
    pages: nids => resolveDocNidsWithSpace(auth, nids),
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
 *   under the space's slug (./okf-bundle.ts). The ZIP holds the space folder.
 * - Holds each page file the caller may download once, linked relatively.
 * - 409 when two pages share a file.
 */
export async function exportBundleOkf(event: H3Event, path: string): Promise<Uint8Array> {
  const scope = await okfBundleScope(event, path)
  if (!scope) {
    throw createError({ statusCode: 404, statusMessage: 'Not found' })
  }
  if (treePaths(scope.roots).length > BUNDLE_MAX_PAGES) {
    throw createError({ statusCode: 413, statusMessage: `A bundle holds at most ${BUNDLE_MAX_PAGES} pages` })
  }
  const stop = exportStop(event, BUNDLE_TIMEOUT_MS)
  try {
    return await buildBundle(event, path, scope, stop.abort)
  }
  finally {
    stop.release()
  }
}

/**
 * The ZIP of an OKF bundle of `scope`; see {@link exportBundleOkf}.
 *
 * `abort` stops the work: each batch checks it, and it cancels the downloads.
 */
async function buildBundle(
  event: H3Event,
  path: string,
  scope: NonNullable<Awaited<ReturnType<typeof okfBundleScope>>>,
  abort: AbortController,
): Promise<Uint8Array> {
  const paths = treePaths(scope.roots)
  const reads = new Map<string, CePageRead>()
  await inBatches(paths, abort.signal, async (pagePath) => {
    const found = await fetchCePage(event, pagePath)
    if (found) {
      reads.set(pagePath, found)
    }
  })
  const roots = pagesWithRead(scope.roots, reads)
  const specs = await fetchFrontmatterSpecs(event)
  const filing: OkfFiling = {
    spaces: await readableSpaces(event),
    pages: spacePages(scope.space, scope.tree),
  }
  const format: MarkdownFormat = { blockIds: false, filing }
  const pageFiles = bundlePageFiles(treePaths(roots), reads, filing)
  const files: Record<string, string> = {}
  const descriptions = new Map<string, string>()
  const assets = new Map<string, BundleAsset>()
  const takenAssetFiles = new Set<string>()
  await inBatches(treePaths(roots), abort.signal, async (pagePath) => {
    const found = reads.get(pagePath)!
    const file = pageFiles.get(pagePath)!
    const fileResolver = bundleFileResolver(event, scope.space, file, assets, takenAssetFiles)
    const { document, description } = await exportMarkdownOfPage(event, found, specs, format, fileResolver)
    files[file] = document
    if (description) {
      descriptions.set(pagePath, description)
    }
  })
  const index = okfSpaceIndexFile(scope.space)
  files[index] = bundleIndex(index, scope.space, roots, descriptions, { ...scope.meta, origin: publicOrigin(event) })
  const pageBytes = Object.values(files).reduce((sum, document) => sum + Buffer.byteLength(document), 0)
  const assetBytes = await downloadAssets(event, [...assets.values()], pageBytes, abort)

  setResponseHeaders(event, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${pageExportFileName(path, 'okf.zip')}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  return zipBundle(files, assetBytes)
}

/**
 * The bundle file of each page in `paths`, by page path.
 *
 * 409 when two pages share a file: the bundle would hold only one of them.
 */
function bundlePageFiles(paths: string[], reads: Map<string, CePageRead>, filing: OkfFiling): Map<string, string> {
  const files = new Map(paths.map(path => [path, okfFileOfRead(reads.get(path)!, filing)]))
  const shared = okfSharedPageFile(files)
  if (shared) {
    throw createError({
      statusCode: 409,
      statusMessage: `Pages ${shared.pages[0]} and ${shared.pages[1]} share the file ${shared.file}`,
    })
  }
  return files
}

/**
 * The file lookup of one bundle page: files on Drupal's private-file route
 * link relatively to their bundle file, other files by their URL.
 *
 * - `from` is the page's bundle file.
 * - Each file is added to `assets` once, by UUID; `taken` holds the bundle files given out.
 */
function bundleFileResolver(
  event: H3Event,
  space: string,
  from: string,
  assets: Map<string, BundleAsset>,
  taken: Set<string>,
): OkfResolvers['files'] {
  return async (uuids) => {
    const found = await resolveFileUuids(forwardedAuthHeaders(event), uuids)
    const answer: Record<string, OkfFileRef> = {}
    for (const [uuid, file] of Object.entries(found)) {
      const storedPath = privateFilePath(file.url)
      if (storedPath === null) {
        answer[uuid] = file
        continue
      }
      let asset = assets.get(uuid)
      if (!asset) {
        asset = { file: bundleAssetFile(space, storedPath, taken), url: file.url, size: file.size }
        assets.set(uuid, asset)
      }
      answer[uuid] = { url: encodedBundleHref(from, asset.file), name: file.name }
    }
    return answer
  }
}

/** The public URL prefix of Drupal's private-file route. */
function privateFilesPrefix(): string {
  return `${publicDrupalBaseUrl()}/system/files/`
}

/**
 * The decoded path of a file below Drupal's private-file route.
 *
 * - Null for another URL.
 * - 503 for a malformed percent-encoding.
 */
function privateFilePath(url: string): string | null {
  const prefix = privateFilesPrefix()
  if (!url.startsWith(prefix)) {
    return null
  }
  try {
    return url.slice(prefix.length).split('/').map(segment => decodeURIComponent(segment)).join('/')
  }
  catch {
    console.error(`[page-export] bundle file has a malformed URL: ${loggablePath(new URL(url).pathname)}`)
    throw bundleFileUnavailable()
  }
}

/** The 503 of a bundle file that is unavailable. */
function bundleFileUnavailable(): Error {
  return createError({ statusCode: 503, statusMessage: 'A file of the bundle is unavailable' })
}

/** The 504 of an export past its deadline. */
function exportTooLong(): Error {
  return createError({ statusCode: 504, statusMessage: 'The export took too long' })
}

/** The quiet error of an export whose caller closed the connection. */
function callerClosed(): Error {
  return createError({ statusCode: 499, statusMessage: 'The caller closed the connection' })
}

/**
 * Stops an export after `timeoutMs` (504) and when the caller closes the
 * connection; `release` detaches both.
 */
function exportStop(event: H3Event, timeoutMs: number): { abort: AbortController, release: () => void } {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(exportTooLong()), timeoutMs)
  const callerLeft = () => abort.abort(callerClosed())
  event.node.res.once('close', callerLeft)
  if (event.node.res.destroyed) {
    callerLeft()
  }
  const release = () => {
    clearTimeout(timer)
    event.node.res.off('close', callerLeft)
  }
  return { abort, release }
}

/**
 * Downloads the bundle's files as the caller, each by its bundle file.
 *
 * - 413 when the pages' `pageBytes` and the files exceed {@link BUNDLE_MAX_MB},
 *   by Drupal's recorded sizes before any download, and by the bytes read.
 * - 503 when a file does not download.
 * - `abort` and the first failure stop every download.
 */
async function downloadAssets(
  event: H3Event,
  assets: BundleAsset[],
  pageBytes: number,
  abort: AbortController,
): Promise<Record<string, Uint8Array>> {
  const maxBytes = BUNDLE_MAX_MB * 1024 * 1024
  const recordedBytes = assets.reduce((sum, asset) => sum + asset.size, pageBytes)
  if (recordedBytes > maxBytes) {
    throw bundleTooBig()
  }
  const budget = { bytesLeft: maxBytes - pageBytes }
  const downloaded: Record<string, Uint8Array> = {}
  try {
    await inBatches(assets, abort.signal, async (asset) => {
      downloaded[asset.file] = await downloadAsset(event, asset, budget, abort.signal)
    })
  }
  catch (error) {
    // A failed fetch of an aborted download is the abort's reason.
    if (abort.signal.aborted) {
      throw abort.signal.reason
    }
    abort.abort(error)
    throw error
  }
  return downloaded
}

/**
 * One bundle file, downloaded as the caller.
 *
 * - Reads stop at `budget.bytesLeft`, shared by all downloads: 413 beyond it.
 * - 503 when the file does not download.
 */
async function downloadAsset(
  event: H3Event,
  asset: BundleAsset,
  budget: { bytesLeft: number },
  signal: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetchPageFileAsReader(event, asset.url, signal)
  if (!response?.ok || !response.body) {
    console.error(`[page-export] bundle file download answered ${response?.status}: ${loggablePath(new URL(asset.url).pathname)}`)
    throw bundleFileUnavailable()
  }
  const announcedBytes = Number(response.headers.get('Content-Length') ?? 0)
  if (announcedBytes > budget.bytesLeft) {
    await response.body.cancel()
    throw bundleTooBig()
  }
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    budget.bytesLeft -= chunk.length
    if (budget.bytesLeft < 0) {
      throw bundleTooBig()
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** The 413 of a bundle over {@link BUNDLE_MAX_MB}. */
function bundleTooBig(): Error {
  return createError({ statusCode: 413, statusMessage: `A bundle holds at most ${BUNDLE_MAX_MB} MB` })
}

/**
 * The published pages an OKF bundle of `path` starts from, its own path, its
 * space's slug, the space's page tree and its title.
 *
 * - `path` is a space slug, or a page path inside a space.
 * - Null when the caller sees no such space or published page.
 */
export async function okfBundleScope(event: H3Event, path: string): Promise<{ path: string, space: string, tree: KbNavNode[], roots: OkfBundlePage[], meta: Omit<OkfBundleMeta, 'origin'> } | null> {
  const slug = path.split('/')[0]!
  const space = await readSpace(event, slug)
  if (!space) {
    return null
  }
  const roots = publishedPages(space.tree)
  if (path === slug) {
    return { path: `/${space.slug}`, space: space.slug, tree: space.tree, roots, meta: { title: space.name, description: descriptionText(space.description) || undefined } }
  }
  const page = findPage(roots, `/${path}`)
  if (!page) {
    return null
  }
  return { path: page.path, space: space.slug, tree: space.tree, roots: [page], meta: { title: page.title } }
}

/** A page tree: the bundle's or the space read's. */
interface PathTree {
  path: string
  children: PathTree[]
}

/** The paths of every page of the tree, in tree order. */
function treePaths(pages: PathTree[]): string[] {
  return pages.flatMap(page => [page.path, ...treePaths(page.children)])
}

/**
 * Runs `work` on every item, {@link PAGES_AT_ONCE} at a time.
 *
 * Throws the abort reason of `signal` when it is aborted before a batch starts.
 */
async function inBatches<T>(items: T[], signal: AbortSignal, work: (item: T) => Promise<void>): Promise<void> {
  for (let start = 0; start < items.length; start += PAGES_AT_ONCE) {
    signal.throwIfAborted()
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
 * - Links, citations, files and names resolve under the caller's carrier;
 *   files to what `files` answers, if given.
 * - `.okf.md`: the origin of the site is in the frontmatter, as `x-openkb-origin`.
 */
async function exportMarkdownOfPage(
  event: H3Event,
  found: CePageRead,
  specs: FieldSpec[],
  format: MarkdownFormat,
  files?: OkfResolvers['files'],
): Promise<{ document: string, description: string | null }> {
  const { page, props } = found
  const origin = publicOrigin(event)
  const file = format.blockIds ? okfPageFile(page.path) : okfFileOfRead(found, format.filing)
  const links: Pick<OkfResolvers, 'href' | 'link'> = format.blockIds
    ? { href: (target, block) => docLinkHref(target.nid, encodedSitePath(target.path), block) }
    : { href: okfPageHref(file, format.filing), link: okfLinkHref(file, origin, format.filing) }
  const resolvers = pageReferenceResolvers(forwardedAuthHeaders(event))
  const { markdown, sources } = await exportOkfBody(decodePageEntities(page.body), {
    ...resolvers,
    files: files ?? resolvers.files,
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
  if (!url.startsWith(privateFilesPrefix())) {
    return null
  }
  const path = url.slice(publicDrupalBaseUrl().length)
  return fetchUpstream(`${drupalBaseUrl()}${path}`, {
    headers: forwardedAuthHeaders(event),
    redirect: 'manual',
    signal: deadline,
  })
}
