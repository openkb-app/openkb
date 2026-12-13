import { defineEventHandler, createError } from 'h3'
import { pageFrontmatter, pageMarkdown } from '../../utils/frontmatter'
import { pageSources, type OkfPageRef } from '../../utils/okf'
import { PAGE_BODY_MAX_BYTES, readCappedBody } from '../../utils/capped-body'
import { publicOrigin } from '../../utils/public-origin'
import { requireSidecarSecret } from '../../utils/sidecar-secret'
import { parseBlockMeta, NO_ACTOR_NAMES, type ActorNames } from '#shared/page-blocks'

/** What Drupal sends: one published page, read as the caller. */
interface PageMarkdownRequest {
  title: string
  /** The exposed fields, in display order, as `tool_api__get_page` answers them. */
  fields: Record<string, unknown>
  moderationState: string | null
  /** The stored sidecar JSON. */
  blockMeta: string
  names: ActorNames
  /** The page's changed time, in seconds. */
  changed: number | null
  /** The body as the tool serves it. */
  body: string
  /** The pages the body may cite that the caller may read, by nid. */
  pages: Record<number, OkfPageRef>
}

/**
 * Writes a page as the `.md` format for Drupal's `tool_api__get_page`, with the
 * frontmatter builder every other Markdown read uses.
 *
 *   POST /api/comark/page-markdown   { title, fields, …, body, pages }
 *
 * - Returns { markdown }: the frontmatter block above the body.
 * - Drupal resolves the cited pages under the caller's access and sends them.
 * - Internal: requires the key derived from the shared secret (`requireSidecarSecret`).
 */
export default defineEventHandler(async (event) => {
  requireSidecarSecret(event)
  const raw = await readCappedBody(event, PAGE_BODY_MAX_BYTES)
  let page: Partial<PageMarkdownRequest> | undefined
  try {
    page = raw.byteLength > 0 ? JSON.parse(raw.toString('utf8')) : undefined
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid JSON body' })
  }
  if (typeof page?.body !== 'string' || typeof page.title !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'Missing title or body' })
  }
  const pages = page.pages ?? {}
  const frontmatter = pageFrontmatter({
    title: page.title,
    fields: page.fields ?? {},
    moderationState: page.moderationState ?? null,
    blockMeta: parseBlockMeta(page.blockMeta),
    names: { ...NO_ACTOR_NAMES, ...page.names },
    changed: page.changed ?? null,
    sources: await pageSources(page.body, { pages: async () => pages, origin: publicOrigin(event) }),
  })
  return { markdown: pageMarkdown(frontmatter, page.body) }
})
