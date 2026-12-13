import { describe, it, expect } from 'vitest'
import type { Node as PMNode } from '@tiptap/pm/model'
import { editorSchema } from './schema'
import { contentOffsetOf } from './content-offset'

function para(text: string, id: string | null): PMNode {
  return editorSchema.node('paragraph', { id }, text ? [editorSchema.text(text)] : [])
}

describe('contentOffsetOf', () => {
  it('is the text offset itself for a block that holds nothing but text', () => {
    const node = para('The quick brown fox', 'b-1')
    expect(contentOffsetOf(node, 4)).toBe(4)
    expect(contentOffsetOf(node, 9)).toBe(9)
  })

  it('counts an inline node that carries no characters', () => {
    const node = editorSchema.node('paragraph', { id: 'b-1' }, [
      editorSchema.text('ab'),
      editorSchema.node('hardBreak'),
      editorSchema.text('cd'),
    ])
    // "abcd" as text; the break occupies one position between them.
    expect(contentOffsetOf(node, 2)).toBe(2)
    expect(contentOffsetOf(node, 3)).toBe(4)
  })

  it('clamps past the end of the block rather than pointing outside it', () => {
    expect(contentOffsetOf(para('abc', 'b-1'), 99)).toBe(3)
  })

  it('counts the text inside nested blocks', () => {
    const list = editorSchema.node('bulletList', { id: 'b-1' }, [
      editorSchema.node('listItem', null, [para('ab', null)]),
      editorSchema.node('listItem', null, [para('cd', null)]),
    ])
    // "abcd" as text; "cd" is the second item's paragraph text, at 8.
    expect(contentOffsetOf(list, 1)).toBe(3)
    expect(contentOffsetOf(list, 3)).toBe(9)
  })

  it('puts a start at a text-node boundary into the later node', () => {
    const list = editorSchema.node('bulletList', { id: 'b-1' }, [
      editorSchema.node('listItem', null, [para('ab', null)]),
      editorSchema.node('listItem', null, [para('cd', null)]),
    ])
    expect(contentOffsetOf(list, 2)).toBe(4)
    expect(contentOffsetOf(list, 2, 1)).toBe(8)
  })

})
