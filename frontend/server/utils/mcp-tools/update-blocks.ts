import type { H3Event } from 'h3'
import { readBlockOpList, type BlockOp } from '../agent-peer'
import { forwardedAuthHeaders } from '../actor'
import { resolveDocNids } from '../doc-links'
import { fetchCePageFollowingRedirects } from '../drupal'
import { pageReferenceResolvers, readableSpaces } from '../page-export'
import { danglingReferenceWarnings, resolvePageLinks, type SitePathTarget } from '../written-refs'
import { TARGET_PROPERTIES, WRITE_OUTPUT_SCHEMA } from './schemas'
import { runWrite, withWarnings, writeRefusal } from './write'
import type { KbTool } from './types'

/**
 * Writes prose block by block, into the page's live editing session.
 *
 * Each op names its block by the `{#b-…}` id every read carries and its
 * version by `expect`, so a write refused for staleness comes back with what
 * the retry needs (`server/utils/agent-peer.ts`).
 *
 * Links to pages here, relative or by site path, are written as `:doc`.
 * The answer's `warnings` name references to nothing here and relative page
 * links to no page; the write still goes through.
 */
export function updateBlocksTool(): KbTool {
  return {
    name: 'updateBlocks',
    manifestName: 'update_blocks',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPERTIES,
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              after: { type: 'string' },
              before: { type: 'string' },
              // No anchor at all: chains after the previous op. The first op in
              // a list must name a block, unless the page holds none.
              markdown: { type: 'string' },
              expect: { type: 'string' },
            },
            required: ['markdown'],
            additionalProperties: false,
          },
        },
      },
      required: ['blocks'],
      additionalProperties: false,
    },
    outputSchema: WRITE_OUTPUT_SCHEMA,
    async run(args, { event }) {
      const read = readBlockOpList(args.blocks)
      if ('fault' in read) return writeRefusal(read.fault)
      const linked = await withPageLinksResolved(event, args, read.ops)
      const result = await runWrite(event, args, { blocks: linked.ops })
      if (result.failed) return result
      const dangling = await danglingReferenceWarnings(
        linked.ops.map(op => op.markdown),
        pageReferenceResolvers(forwardedAuthHeaders(event)),
      )
      return withWarnings(result, [...linked.warnings, ...dangling])
    },
  }
}

/** The site path of the page written to; null when the target names none. */
async function targetPagePath(event: H3Event, args: Record<string, unknown>): Promise<string | null> {
  if (typeof args.path === 'string' && args.path !== '') {
    return `/${args.path.replace(/#.*$/, '').replace(/\.md$/, '').replace(/^\/+/, '')}`
  }
  const nid = Number(args.nid)
  if (!Number.isInteger(nid) || nid <= 0) return null
  const pages = await resolveDocNids(forwardedAuthHeaders(event), [nid])
  return pages[nid]?.path ?? null
}

/** The ops with their page links resolved against the page written to. */
async function withPageLinksResolved(
  event: H3Event,
  args: Record<string, unknown>,
  ops: BlockOp[],
): Promise<{ ops: BlockOp[], warnings: string[] }> {
  let from: Promise<string | null> | undefined
  const pagePath = () => from ??= targetPagePath(event, args)
  let spaces: Set<string> | undefined
  const lookup = async (sitePath: string): Promise<SitePathTarget> => {
    const segments = sitePath.split('/').filter(Boolean)
    if (segments.length === 1) {
      spaces ??= new Set((await readableSpaces(event)).values())
      if (spaces.has(segments[0]!)) return 'space'
    }
    return await pageAt(event, sitePath)
  }
  const warnings: string[] = []
  const resolved: BlockOp[] = []
  for (const op of ops) {
    const linked = await resolvePageLinks(op.markdown, pagePath, lookup)
    warnings.push(...linked.warnings)
    resolved.push({ ...op, markdown: linked.markdown })
  }
  return { ops: resolved, warnings }
}

/** The page the writer may read at the site path, or that it redirects to; else null. */
async function pageAt(event: H3Event, sitePath: string): Promise<SitePathTarget> {
  try {
    const found = await fetchCePageFollowingRedirects(event, sitePath)
    if (!found) return null
    const { page } = found.read
    return { nid: page.nid, title: page.title, ...(found.redirected ? { redirectedTo: page.path } : {}) }
  }
  catch (err) {
    if ((err as { statusCode?: number }).statusCode === 403) return null
    throw err
  }
}
