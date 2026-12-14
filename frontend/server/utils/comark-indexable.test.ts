import { describe, it, expect, vi } from 'vitest'
import { markdownToIndexable } from './comark-indexable'
import { fetchAccountNames } from './account-names'

vi.mock('./account-names', () => ({
  fetchAccountNames: vi.fn(async (uids: Iterable<number>) => {
    const site = new Map([[7, 'Avery Quinn'], [12, 'Sam Lee']])
    return new Map([...uids].flatMap(uid => site.has(uid) ? [[uid, site.get(uid)!] as const] : []))
  }),
}))

describe('markdownToIndexable', () => {
  it('returns no chunk for empty markdown', async () => {
    expect(await markdownToIndexable('')).toEqual({ chunks: [] })
  })

  it('answers one section per heading, the page heading in their path', async () => {
    const out = await markdownToIndexable('# Rotation notes {#b-1111}\n\nwho is on call {#b-2222}\n\n## Handover {#b-3333}\n\nwhat the shift hands over {#b-4444}\n')
    expect(out.chunks).toEqual([
      { block_id: 'b-1111', block_ids: ['b-1111', 'b-2222'], heading_path: ['Rotation notes'], part: 0, text: 'Rotation notes\n\nwho is on call', cites: [], links: [] },
      { block_id: 'b-3333', block_ids: ['b-3333', 'b-4444'], heading_path: ['Rotation notes', 'Handover'], part: 0, text: 'Handover\n\nwhat the shift hands over', cites: [], links: [] },
    ])
  })

  it('carries what the chunk\u2019s blocks cite and link to', async () => {
    const out = await markdownToIndexable([
      '# Page {#b-1111}',
      '',
      'Derived from it. :citation{nid="42" block="b-4f2a" v="aaaaaaaaaaaa"} {#b-2222}',
      '',
      'See :doc[Release process]{nid="7"} and :citation{url="https://example.org/"}. {#b-3333}',
    ].join('\n'))
    expect(out.chunks).toHaveLength(1)
    // The page and the block are both edges; an external citation is neither.
    expect(out.chunks[0]).toMatchObject({ cites: ['42', '42#b-4f2a'], links: ['7'] })
  })

  it('carries the edges of a block that is nothing but a citation', async () => {
    const out = await markdownToIndexable([
      'Prose here. {#b-1111}',
      '',
      ':citation{nid="42" block="b-a" v="aaaaaaaaaaaa"} {#b-2222}',
    ].join('\n'))
    // A citation is no words, so that block is no chunk of its own — but the
    // chunk it sits in still says what it cites.
    expect(out.chunks).toHaveLength(1)
    expect(out.chunks[0]).toMatchObject({ text: 'Prose here.', cites: ['42', '42#b-a'] })
  })

  it('gives each section only the edges its own blocks hold', async () => {
    const out = await markdownToIndexable([
      '## First {#b-1111}',
      '',
      'Derived. :citation{nid="42" block="b-a" v="aaaaaaaaaaaa"} {#b-2222}',
      '',
      '## Second {#b-3333}',
      '',
      'Elsewhere. :citation{nid="7" block="b-b" v="bbbbbbbbbbbb"} {#b-4444}',
    ].join('\n'))
    expect(out.chunks.map(chunk => chunk.cites)).toEqual([['42', '42#b-a'], ['7', '7#b-b']])
  })

  it('chunks to the token target and cap the caller names', async () => {
    const md = `# Page {#b-1111}\n\n${'word '.repeat(80)} {#b-2222}\n\n${'other '.repeat(80)} {#b-3333}\n`
    const wide = await markdownToIndexable(md, undefined, { targetTokens: 300, maxTokens: 500 })
    const narrow = await markdownToIndexable(md, undefined, { targetTokens: 20, maxTokens: 40 })
    expect(narrow.chunks.length).toBeGreaterThan(wide.chunks.length)
  })

  it('indexes a document link as its words', async () => {
    const out = await markdownToIndexable('See :doc[Release process]{nid="42"} first. {#b-71c2}')
    expect(out.chunks[0]!.text).toContain('Release process')
  })

  it('keeps script and style out of the sections', async () => {
    const out = await markdownToIndexable('<style>p{color:red}</style>\n\n<script>alert(1)</script>\n\nVisible. {#b-71c2}\n')
    const text = out.chunks.map(chunk => chunk.text).join('\n')
    expect(text).not.toContain('alert(1)')
    expect(text).toContain('Visible.')
  })

  it('carries the words of a component body', async () => {
    const out = await markdownToIndexable('# Page {#b-1111}\n\n::callout{type="info"}\ninside callout\n::\n')
    expect(out.chunks.map(chunk => chunk.text).join('\n')).toContain('inside callout')
  })

  describe('a component\'s stored props', () => {
    /** The page's chunk text, one string. */
    async function indexedText(markdown: string): Promise<string> {
      return (await markdownToIndexable(markdown)).chunks.map(chunk => chunk.text).join('\n')
    }

    it('go in front of its body, in declaration order', async () => {
      const text = await indexedText('# Page {#b-1111}\n\n::decision{owner="7, 12" date="2026-11-10" status="accepted" title="Ship on Thursdays" #b-2222}\nOnce a week.\n::\n')
      expect(text).toContain('Ship on Thursdays accepted 2026-11-10 Avery Quinn Sam Lee Once a week.')
    })

    it('name the users of a user list as the site calls them, an unknown uid by nothing', async () => {
      const text = await indexedText('# Page {#b-1111}\n\n::decision{owner="Stored Name (7), 99" title="Ship" #b-2222}\nA.\n::\n')
      expect(text).toContain('Ship Avery Quinn A.')
      expect(text).not.toContain('Stored Name')
      expect(fetchAccountNames).toHaveBeenLastCalledWith([7, 99])
    })

    it('include a collapsible section\'s summary, closed or open', async () => {
      const text = await indexedText('# Page {#b-1111}\n\n::details{summary="Why we pin the version"}\nThe next one breaks the build.\n::\n')
      expect(text).toContain('Why we pin the version The next one breaks the build.')
      const open = await indexedText('# Page {#b-1111}\n\n::details{summary="Server logs" open}\nThe last run.\n::\n')
      expect(open).toContain('Server logs The last run.')
      expect(open).not.toContain('true')
    })

    it('put a lone prop in front of its body: an infobox title', async () => {
      const text = await indexedText('# Page {#b-1111}\n\n::infobox{title="Good to know"}\nBox line.\n::\n')
      expect(text).toContain('Good to know Box line.')
    })

    it('leave out a prop tagged @notIndexed', async () => {
      const text = await indexedText('# Page {#b-1111}\n\nSee :doc[Release notes]{nid="4242"} and ask :mention[Avery]{uid="7"} today. {#b-3333}\n')
      expect(text).toContain('See Release notes and ask Avery today.')
      expect(text).not.toContain('4242')
      expect(text).not.toMatch(/\b7\b/)
    })

    it('leave out a callout type: it is a tone, not words', async () => {
      const text = await indexedText('# Page {#b-1111}\n\n::callout{type="warning"}\nMind the gap.\n::\n')
      expect(text).toContain('Mind the gap.')
      expect(text).not.toContain('warning')
    })
  })
})
