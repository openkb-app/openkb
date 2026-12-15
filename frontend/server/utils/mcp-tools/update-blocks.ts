import type { H3Event } from 'h3'
import { readBlockOpList, type BlockOp } from '../agent-peer'
import { forwardedAuthHeaders } from '../actor'
import { fetchCePageFollowingRedirects } from '../drupal'
import { pageReferenceResolvers } from '../page-export'
import { danglingReferenceWarnings, resolvePageLinks, type PageAtPath } from '../written-refs'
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
 * Links to pages here, by site path or relative to the `path` written to,
 * are written as `:doc`. The answer's `warnings` name references to nothing
 * here and relative page links to no page; the write still goes through.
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
      // A link in several blocks is named once.
      const linkWarnings = new Set<string>()
      const result = await runWrite(event, args, async (subject) => {
        const blocks: BlockOp[] = []
        for (const op of read.ops) {
          const linked = await resolvePageLinks(
            op.markdown,
            subject.path ?? null,
            sitePath => pageAt(event, sitePath),
          )
          for (const warning of linked.warnings) {
            linkWarnings.add(warning)
          }
          blocks.push({ ...op, markdown: linked.markdown })
        }
        return { blocks }
      })
      if (result.failed) return result
      const dangling = await danglingReferenceWarnings(
        read.ops.map(op => op.markdown),
        pageReferenceResolvers(forwardedAuthHeaders(event)),
      )
      return withWarnings(result, [...linkWarnings, ...dangling])
    },
  }
}

/** The page the writer may read at the site path, or that it redirects to; else null. */
async function pageAt(event: H3Event, sitePath: string): Promise<PageAtPath | null> {
  try {
    const found = await fetchCePageFollowingRedirects(event, sitePath)
    if (!found) return null
    const { page } = found.read
    return { nid: page.nid, title: page.title, redirectedTo: found.redirected ? page.path : undefined }
  }
  catch (err) {
    if ((err as { statusCode?: number }).statusCode === 403) return null
    throw err
  }
}
