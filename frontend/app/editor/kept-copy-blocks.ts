import type { JSONContent } from '@tiptap/core'
import { blockIdOf } from '#shared/page-blocks'
import { serializeDocToMarkdown } from '#shared/comark/markdown-engine'

/**
 * How a block of a kept copy differs from the page:
 * - `changed`: the page's block with the same id has other text;
 * - `missing`: no block of the page has its id;
 * - `null`: the page holds the same block.
 */
export type KeptBlockChange = 'changed' | 'missing' | null

/** One top-level block of a kept copy, as the Show dialog lists it. */
export interface KeptCopyBlock {
  /** The block as Markdown, without its block id. */
  markdown: string
  change: KeptBlockChange
}

/** Lists the copy's top-level blocks, each marked by how it differs from the page. */
export async function compareKeptCopy(copy: JSONContent, page: JSONContent): Promise<KeptCopyBlock[]> {
  const pageBlocks = new Map<string, string>()
  for (const node of page.content ?? []) {
    const id = blockIdOf(node)
    if (id) {
      pageBlocks.set(id, await renderBlockWithoutId(node))
    }
  }
  const blocks: KeptCopyBlock[] = []
  for (const node of copy.content ?? []) {
    const markdown = await renderBlockWithoutId(node)
    if (markdown === '') {
      continue
    }
    const id = blockIdOf(node)
    const onPage = id ? pageBlocks.get(id) : undefined
    blocks.push({ markdown, change: blockChange(markdown, onPage) })
  }
  return blocks
}

/** The change of a block, given the page's Markdown of the same id. */
function blockChange(markdown: string, onPage: string | undefined): KeptBlockChange {
  if (onPage === undefined) {
    return 'missing'
  }
  return onPage === markdown ? null : 'changed'
}

/** Renders one top-level block as Markdown, without the `{#b-…}` of its id. */
function renderBlockWithoutId(node: JSONContent): Promise<string> {
  const withoutId = { ...node, attrs: { ...node.attrs, id: null } }
  return serializeDocToMarkdown({ type: 'doc', content: [withoutId] })
}
