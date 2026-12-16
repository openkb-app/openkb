import { describe, expect, it, vi } from 'vitest'
import { bodySources, okfFrontmatterWithSources, type SourcePages } from './okf-sources'

/** Pages 42 and 43 are readable; others are not. */
async function readablePages(nids: number[]): Promise<SourcePages> {
  const known: SourcePages = {
    42: { title: 'Getting started', path: '/general/getting-started' },
    43: { title: 'Release notes', path: '/general/release-notes' },
  }
  return Object.fromEntries(nids.flatMap(nid => known[nid] ? [[nid, known[nid]]] : []))
}

describe('bodySources', () => {
  it('lists each citation target once, in order, on the origin; a page the reader may not see by its node id only', async () => {
    const body = 'A claim.:citation{nid="42" block="b-2"} Gone.:citation{nid="99"} Web.:citation{url="https://example.com/x"} Again.:citation{nid="42" block="b-2"} Notes.:citation{nid="43"} {#b-1}'

    expect(await bodySources(body, readablePages, 'https://kb.example')).toEqual([
      { id: 'getting-started-b-2', resource: 'https://kb.example/general/getting-started#b-2', title: 'Getting started' },
      { id: 'node-99', resource: 'https://kb.example/node/99' },
      { id: 'example.com', resource: 'https://example.com/x', title: 'example.com' },
      { id: 'release-notes', resource: 'https://kb.example/general/release-notes', title: 'Release notes' },
    ])
  })

  it('reads no citation in code', async () => {
    const body = 'Code `:citation{nid="42"}` {#b-1}\n\n```\n:citation{nid="43"}\n```\n'

    expect(await bodySources(body, readablePages, 'https://kb.example')).toEqual([])
  })
})

describe('okfFrontmatterWithSources', () => {
  it('adds sources to Drupal\'s keys as the last key', () => {
    const keys = { 'type': 'guide', 'title': 'T', 'status': 'stable', 'x-openkb-owner': 'Ada' }
    const frontmatter = okfFrontmatterWithSources(keys, [{ id: 'a', resource: 'https://kb.example/a' }])

    expect(Object.keys(frontmatter)).toEqual(['type', 'title', 'status', 'x-openkb-owner', 'sources'])
  })

  it('adds no empty sources', () => {
    expect(okfFrontmatterWithSources({ type: 'Page', title: 'T' }, [])).toEqual({ type: 'Page', title: 'T' })
  })

  it('logs a missing prop, one that is no object, or one without type or title, and reads it as no keys', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(okfFrontmatterWithSources(undefined, [])).toEqual({})
    expect(okfFrontmatterWithSources([1], [])).toEqual({})
    expect(okfFrontmatterWithSources('{"type":"Page","title":"T"}', [])).toEqual({})
    expect(okfFrontmatterWithSources({ type: 'Page' }, [])).toEqual({ type: 'Page' })

    expect(error).toHaveBeenCalledTimes(4)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('lacks type or title'), undefined)
    error.mockRestore()
  })
})
