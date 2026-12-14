import type { H3Event } from 'h3'
import { readBlockOpList, type BlockOp } from '../agent-peer'
import { forwardedAuthHeaders } from '../actor'
import { resolveDocNids } from '../doc-links'
import { fetchCePage } from '../drupal'
import { pageReferenceResolvers, readableSpaces } from '../page-export'
import { danglingReferenceWarnings, resolveRelativePageLinks } from '../written-refs'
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
      const linked = await withRelativePageLinksResolved(event, args, read.ops)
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

/** The ops with their relative page links resolved against the page written to. */
async function withRelativePageLinksResolved(
  event: H3Event,
  args: Record<string, unknown>,
  ops: BlockOp[],
): Promise<{ ops: BlockOp[], warnings: string[] }> {
  let from: Promise<string | null> | undefined
  const pagePath = () => from ??= targetPagePath(event, args)
  let spaces: Set<string> | undefined
  const exists = async (sitePath: string): Promise<boolean> => {
    const segments = sitePath.split('/').filter(Boolean)
    if (segments.length === 1) {
      spaces ??= new Set((await readableSpaces(event)).values())
      return spaces.has(segments[0]!)
    }
    return await pageExistsAt(event, sitePath)
  }
  const warnings: string[] = []
  const resolved: BlockOp[] = []
  for (const op of ops) {
    const linked = await resolveRelativePageLinks(op.markdown, pagePath, exists)
    warnings.push(...linked.warnings)
    resolved.push({ ...op, markdown: linked.markdown })
  }
  return { ops: resolved, warnings }
}

/** Whether a page the writer may read is at the site path. */
async function pageExistsAt(event: H3Event, sitePath: string): Promise<boolean> {
  try {
    return (await fetchCePage(event, sitePath)) !== null
  }
  catch (err) {
    if ((err as { statusCode?: number }).statusCode === 403) return false
    throw err
  }
}
