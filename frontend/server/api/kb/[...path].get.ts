import { defineEventHandler, getRouterParam, createError, setResponseHeaders, type H3Event } from 'h3'
import { findKbPageByPath } from '../../utils/drupal'
import { getKbPageDocument } from '../../utils/kb-read'
import { exportBundleOkf, exportPageHtml, exportPageMarkdown } from '../../utils/page-export'

/** The headers of a Markdown export. */
const MARKDOWN_EXPORT_HEADERS = {
  'Content-Type': 'text/markdown; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

/**
 * GET /api/kb/<space>/<slug>(.md|.html) and /api/kb/<space>/<slug>/draft.(md|html)
 *
 * One catch-all, because a page's address is its multi-segment space-scoped
 * path now (`team-wiki/getting-started`) — a single `[slug]` param cannot carry
 * the slash. It serves three shapes off that path:
 *
 *  - `<path>/draft.md` → the stored working copy: the same format as the
 *    published `.md`, the forward draft's revision. Unsaved session edits
 *    are not in it. An account that may not write the page is refused with
 *    a 403 — the address is for the surfaces that edit. An editor whose page
 *    carries no forward draft reads the published body here, which is what
 *    their write would start from.
 *  - `<path>.md` → the wire format: the OKF frontmatter, Drupal's keys plus
 *    `sources` (server/utils/okf-sources.ts), above the *published* comark
 *    body (text/markdown). Draft writes are invisible here by design.
 *  - `<path>.okf.md` → the export: the same frontmatter above the body, each
 *    reference with what it points to beside its id (server/utils/okf.ts).
 *  - `<path>.openkb.md` → the same export with the block ids.
 *  - `<space>.okf.zip` and `<path>.okf.zip` → the space, or the page with its
 *    subpages, as a zipped OKF bundle (server/utils/okf-bundle.ts).
 *  - `<path>.html` and `<path>/draft.html` → the same two versions as one
 *    self-contained print HTML file, a download (server/utils/page-export.ts).
 *  - `<path>` (no suffix) → a small JSON view of the published page.
 *
 * h3 decodes the path except `%25` and `%2F`; the param is decoded for those
 * too, so an alias holding `%` is found and a `%2F` reads as `/`.
 *
 * A page slugged `draft` is told apart from the draft suffix
 * ({@link workingCopyStem}): `<space>/draft.md` leaves no page path, and
 * `<path>/draft.md` reads the published page when `<path>/draft` is a page.
 */
export default defineEventHandler(async (event) => {
  const path = getRouterParam(event, 'path', { decode: true })
  if (!path) throw createError({ statusCode: 400, statusMessage: 'Missing path' })

  const htmlDraftStem = await workingCopyStem(event, path, 'html')
  if (htmlDraftStem) {
    return exportPageHtml(event, htmlDraftStem, 'working-copy')
  }
  if (path.endsWith('.html')) {
    return exportPageHtml(event, path.slice(0, -'.html'.length), 'default')
  }

  if (path.endsWith('.okf.zip')) {
    return exportBundleOkf(event, path.slice(0, -'.okf.zip'.length))
  }

  if (path.endsWith('.okf.md')) {
    const document = await exportPageMarkdown(event, path.slice(0, -'.okf.md'.length), false)
    setResponseHeaders(event, MARKDOWN_EXPORT_HEADERS)
    return document
  }
  if (path.endsWith('.openkb.md')) {
    const document = await exportPageMarkdown(event, path.slice(0, -'.openkb.md'.length), true)
    setResponseHeaders(event, MARKDOWN_EXPORT_HEADERS)
    return document
  }

  const draftStem = await workingCopyStem(event, path, 'md')
  if (draftStem) {
    const document = await getKbPageDocument(event, draftStem, 'working-copy')
    if (document === null) throw createError({ statusCode: 404, statusMessage: 'Page not found' })
    event.node.res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
    // Names the revision this body came from, so a caller reading both
    // addresses can tell them apart without comparing content.
    event.node.res.setHeader('X-OpenKB-Revision', 'working-copy')
    return document
  }

  if (path.endsWith('.md')) {
    const document = await getKbPageDocument(event, path)
    if (document === null) throw createError({ statusCode: 404, statusMessage: 'Page not found' })
    event.node.res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
    return document
  }

  const page = await findKbPageByPath(event, path)
  if (!page) throw createError({ statusCode: 404, statusMessage: 'Page not found' })
  return {
    path: page.path,
    title: page.title,
    body: page.body,
  }
})

/**
 * The page path a working-copy address `<path>/draft.<extension>` names.
 *
 * - Undefined for any other path, and for `<space>/draft.<extension>`.
 * - Undefined when `<path>/draft` is a page of its own: a subpage titled
 *   "Draft" answers with its published branch.
 */
async function workingCopyStem(event: H3Event, path: string, extension: 'md' | 'html'): Promise<string | undefined> {
  const suffix = `/draft.${extension}`
  if (!path.endsWith(suffix)) return undefined
  const stem = path.slice(0, -suffix.length)
  if (!stem.includes('/')) return undefined
  // A subpage the account may not read: its 403 would show that it exists.
  if (await findKbPageByPath(event, `${stem}/draft`).catch(() => null)) return undefined
  return stem
}
