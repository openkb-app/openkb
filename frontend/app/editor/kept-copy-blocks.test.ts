import { describe, it, expect } from 'vitest'
import { parseMarkdownToJson } from '#shared/comark/markdown-engine'
import { compareKeptCopy } from './kept-copy-blocks'

/** Compares a copy with a page, both given as stored Markdown. */
async function compareMarkdown(copy: string, page: string) {
  return compareKeptCopy(await parseMarkdownToJson(copy), await parseMarkdownToJson(page))
}

describe('compareKeptCopy', () => {
  it('marks blocks changed on the page or missing from it', async () => {
    const copy = [
      '# Release {#b-head01}',
      'Run the checks first. {#b-same01}',
      'Then tag the release, offline. {#b-edit01}',
      'Typed offline. {#b-new001}',
    ].join('\n\n')
    const page = [
      '# Release {#b-head01}',
      'Run the checks first. {#b-same01}',
      'Then tag the release. {#b-edit01}',
    ].join('\n\n')

    expect(await compareMarkdown(copy, page)).toEqual([
      { markdown: '# Release', change: null },
      { markdown: 'Run the checks first.', change: null },
      { markdown: 'Then tag the release, offline.', change: 'changed' },
      { markdown: 'Typed offline.', change: 'missing' },
    ])
  })

  it('writes no block id markers, on wrapped blocks either', async () => {
    const copy = [
      '- First item\n- Second item {#b-list01}',
      '::callout{#b-call01 type="warning"}\nMind the gap.\n::',
    ].join('\n\n')

    const blocks = await compareMarkdown(copy, '')

    expect(blocks.map(block => block.change)).toEqual(['missing', 'missing'])
    for (const block of blocks) {
      expect(block.markdown).not.toMatch(/#b-/)
    }
    expect(blocks[1]!.markdown).toContain('Mind the gap.')
  })

  it('marks a block without an id as missing', async () => {
    expect(await compareMarkdown('No id here.', 'No id here.')).toEqual([
      { markdown: 'No id here.', change: 'missing' },
    ])
  })
})
