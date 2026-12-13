import type { Node as PMNode } from '@tiptap/pm/model'

/**
 * The offset within a block's inline content that holds text offset
 * `textOffset` of its `textContent`.
 *
 * - An inline node that is not text (an image, a hard break, a mention)
 *   occupies a position and adds no characters.
 * - Text in nested blocks (list items, quoted paragraphs) counts too, as in
 *   `textContent`.
 *
 * `assoc` picks the side at a boundary between two text nodes: -1 the end of
 * the earlier one (a range's end), 1 the start of the later one (its start).
 */
export function contentOffsetOf(node: PMNode, textOffset: number, assoc: -1 | 1 = -1): number {
  let text = 0
  let found: number | null = null
  node.descendants((child, offset) => {
    if (found !== null) return false
    if (!child.isText) return true
    const length = child.text!.length
    if (text + length > textOffset || (assoc < 0 && text + length === textOffset)) found = offset + textOffset - text
    else text += length
    return false
  })
  return found ?? node.content.size
}
