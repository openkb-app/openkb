import { describe, expect, it } from 'vitest'
import { exportOkfBody, pageSources, type OkfFileRef, type OkfResolvers } from './okf'
import { resolvePageLinks, type SitePathTarget } from './written-refs'
import { parseMarkdownToComarkTree, parseMarkdownToDoc, serializeDocToMarkdown } from '#shared/comark/markdown-engine'

const FILE = '0f8c4c2e-1111-4111-8111-111111111111'

/** Resolvers answering a fixed knowledge base: pages 42 and 43, users 3 and 4, one file. */
const resolvers: OkfResolvers = {
  pages: async nids => Object.fromEntries(nids.flatMap(nid => ({
    42: [[42, { title: 'Getting started', path: '/general/getting-started' }]],
    43: [[43, { title: 'Release notes', path: '/general/release-notes' }]],
  } as Record<number, Array<[number, { title: string, path: string }]>>)[nid] ?? [])),
  users: async uids => Object.fromEntries(uids.flatMap(uid => ({ 3: [[3, 'Ada']], 4: [[4, 'Bo']] } as Record<number, Array<[number, string]>>)[uid] ?? [])),
  files: async (uuids) => {
    const known: Record<string, OkfFileRef> = { [FILE]: { url: 'https://cms.example/system/files/pic.png', name: 'pic.png' } }
    return Object.fromEntries(uuids.flatMap(uuid => known[uuid] ? [[uuid, known[uuid]]] : []))
  },
  href: (page, block) => `${page.path}${block ? `#${block}` : ''}`,
  origin: 'https://kb.example',
}

describe('pageSources', () => {
  it('answers the sources the exported body names, absolute URLs on the origin', async () => {
    const body = 'A claim.:citation{nid="42" block="b-2"} Gone.:citation{nid="99"} Web.:citation{url="https://example.com/x"} Notes.:citation{nid="43"} {#b-1}'

    expect(await pageSources(body, resolvers)).toEqual((await exportOkfBody(body, resolvers, { blockIds: true })).sources)
    expect(await pageSources(body, resolvers)).toEqual([
      { id: 'getting-started-b-2', resource: 'https://kb.example/general/getting-started#b-2', title: 'Getting started' },
      { id: 'node-99', resource: 'https://kb.example/node/99' },
      { id: 'example.com', resource: 'https://example.com/x', title: 'example.com' },
      { id: 'release-notes', resource: 'https://kb.example/general/release-notes', title: 'Release notes' },
    ])
  })
})

describe('exportOkfBody', () => {
  /** Exports a body with its block ids and returns its markdown. */
  async function resolveToMarkdown(body: string): Promise<string> {
    return (await exportOkfBody(body, resolvers, { blockIds: true })).markdown
  }

  /** Writes the page links of exported markdown back as `updateBlocks` does. */
  async function writtenBack(markdown: string): Promise<string> {
    const lookup = async (sitePath: string): Promise<SitePathTarget> => {
      const pages = await resolvers.pages([42, 43])
      const found = Object.entries(pages).find(([, page]) => page.path === sitePath)
      return found ? { nid: Number(found[0]), title: found[1].title } : null
    }
    return (await resolvePageLinks(markdown, async () => '/general/here', lookup)).markdown
  }

  /** Imports markdown as the editor does, then writes it as it is stored. */
  async function importAndStore(markdown: string): Promise<string> {
    return serializeDocToMarkdown(await parseMarkdownToDoc(markdown))
  }

  it('writes a page link as a Markdown link: its label, or the title where it has none; a block as the anchor', async () => {
    const markdown = await resolveToMarkdown('See :doc[the guide]{nid="42" block="b-1"} and :doc{nid="43"}. {#b-aaa}')

    expect(markdown).toBe('See [the guide](/general/getting-started#b-1) and [Release notes](/general/release-notes). {#b-aaa}')
  })

  it('writes a list of page links as a list of Markdown links', async () => {
    const markdown = await resolveToMarkdown(':doc{nid="42"} {#b-aaa}\n\n- :doc{nid="42"}\n- :doc[notes]{nid="43"} {#b-bbb}')

    expect(markdown).toBe('[Getting started](/general/getting-started) {#b-aaa}\n\n- [Getting started](/general/getting-started)\n- [notes](/general/release-notes) {#b-bbb}')
  })

  it('writes a cited page\'s link and title beside its id; a URL citation and a page the reader may not see stay as they are', async () => {
    const markdown = await resolveToMarkdown('A claim.:citation{nid="42" block="b-1" v="abc"} Web.:citation{url="https://example.com/x"} Gone.:citation{nid="99"} {#b-aaa}')

    expect(markdown).toBe('A claim.:citation{nid="42" block="b-1" v="abc" href="/general/getting-started#b-1" title="Getting started"} Web.:citation{url="https://example.com/x"} Gone.:citation{nid="99"} {#b-aaa}')
  })

  it('writes a top-level list and table plainly without block ids, in their `::block` wrapper with them', async () => {
    const body = '::block{#b-list}\n- one\n- two\n::\n\n::block{#b-table}\n| a | b |\n| - | - |\n| 1 | 2 |\n::'

    const withIds = (await exportOkfBody(body, resolvers, { blockIds: true })).markdown
    const withoutIds = (await exportOkfBody(body, resolvers, { blockIds: false })).markdown

    expect(withIds).toContain('::block{#b-list}')
    expect(withIds).toContain('::block{#b-table}')
    expect(withIds).not.toMatch(/::(ul|table)\b/)
    expect(withoutIds).not.toContain('::')
    expect(withoutIds).toContain('- one\n- two')
    expect(withoutIds).toMatch(/\| a +\| b +\|/)
  })

  it('writes the names of a mention and a decision owner', async () => {
    const markdown = await resolveToMarkdown([
      'Ask :mention{uid="3"}. {#b-aaa}',
      '',
      '::decision{title="Use X" status="accepted" owner="3, 4" #b-fff}',
      'Because. {#b-ggg}',
      '::',
    ].join('\n'))

    expect(markdown).toContain(':mention{uid="3" name="Ada"}')
    expect(markdown).toContain('owner="3, 4"')
    expect(markdown).toContain('owner-name="Ada, Bo"')
    expect(markdown).toContain('Because.')
  })

  it('writes a file\'s URL and name: src for an image, href for an attachment or embed', async () => {
    const markdown = await resolveToMarkdown([
      `::image{file="${FILE}" alt="Pic" #b-hhh}`,
      '::',
      '',
      `::attachment{file="${FILE}" #b-iii}`,
      '::',
      '',
      `::embed{file="${FILE}" #b-jjj}`,
      '::',
    ].join('\n'))

    expect(markdown).toContain(`::image{file="${FILE}" alt="Pic" #b-hhh src="https://cms.example/system/files/pic.png" name="pic.png"}`)
    expect(markdown).toContain(`::attachment{file="${FILE}" #b-iii href="https://cms.example/system/files/pic.png" name="pic.png"}`)
    expect(markdown).toContain(`::embed{file="${FILE}" #b-jjj href="https://cms.example/system/files/pic.png" name="pic.png"}`)
  })

  it('keeps only the id of a target the reader may not see, and drops values the body planted', async () => {
    const markdown = await resolveToMarkdown([
      'A :doc{nid="99" href="https://evil.test" title="Fake"} and :mention{uid="9" name="Fake Name"}. {#b-aaa}',
      '',
      '![external](https://example.com/x.png)',
    ].join('\n'))

    expect(markdown).toContain(':doc{nid="99"}')
    expect(markdown).toContain(':mention{uid="9"}')
    expect(markdown).not.toContain('evil.test')
    expect(markdown).not.toContain('Fake')
    expect(markdown).toContain('![external](https://example.com/x.png)')
  })

  it('strips backslashes from resolved values, so a name cannot break out of its attribute; a title stays link text', async () => {
    const hostile = '\'\\" href=javascript:alert(1) nid=5 x=\\'
    const { markdown } = await exportOkfBody('See :doc{nid="42"} and :mention{uid="3"}. {#b-aaa}', {
      ...resolvers,
      pages: async () => ({ 42: { title: `${hostile}](javascript:alert(1)) [`, path: '/general/getting-started' } }),
      users: async () => ({ 3: hostile }),
    }, { blockIds: true })
    const tree = await parseMarkdownToComarkTree(markdown)
    const parsed = JSON.stringify(tree)
    const link = /\["a",(\{[^}]*\})/.exec(parsed)
    const mention = /\["mention",(\{[^}]*\})/.exec(parsed)

    expect(JSON.parse(link![1]!)).toEqual({ href: '/general/getting-started' })
    expect(parsed).not.toContain('"href":"javascript')
    expect(Object.keys(JSON.parse(mention![1]!)).sort()).toEqual(['name', 'uid'])
    expect(JSON.parse(mention![1]!)).toMatchObject({ uid: '3' })
  })

  it('round-trips: export, write back, export gives the same body; the write stores the page as it was', async () => {
    const stored = await importAndStore([
      '# Kept {#b-h1}',
      '',
      'See :doc{nid="42"}, :doc[own words]{nid="43" block="b-1"} and :mention{uid="3"}. Braces \\{x\\}. {#b-aaa}',
      '',
      '::callout{type="warning" #b-eee}',
      'Careful. {#b-ccc}',
      '::',
      '',
      '::decision{title="Use X" status="accepted" owner="3, 4" #b-fff}',
      'Because. {#b-ggg}',
      '::',
      '',
      `::image{file="${FILE}" alt="Pic" #b-hhh}`,
      '::',
      '',
      `::attachment{file="${FILE}" description="The file" #b-iii}`,
      '::',
      '',
      `Inline :attachment[the picture]{file="${FILE}"}. {#b-jjj}`,
      '',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '- one {#b-kkk}',
      '- two',
      '',
      '::callout{type="info" #b-lll}',
      '- in',
      '- a callout',
      '::',
      '',
      '```js',
      'const x = 1',
      '```',
    ].join('\n'))

    const exported = await resolveToMarkdown(stored)
    const imported = await importAndStore(await writtenBack(exported))

    expect(exported).not.toBe(stored)
    expect(imported).toBe(stored)
    expect(await resolveToMarkdown(imported)).toBe(exported)
  })

  it('writes a body without references as it is stored', async () => {
    const stored = await importAndStore('Plain **text**, a [link](https://example.com). {#b-aaa}\n\n- one {#b-bbb}\n- two {#b-ccc}')

    expect(await resolveToMarkdown(stored)).toBe(stored)
  })

  it('writes a list as a standard Markdown list, in a block component and with its block id', async () => {
    const markdown = await resolveToMarkdown([
      '::callout{type="info" #b-aaa}',
      '- one',
      '- two',
      '::',
      '',
      '::block{#b-bbb}',
      '- three',
      '- four',
      '::',
    ].join('\n'))

    expect(markdown).toBe([
      '::callout{type="info" #b-aaa}',
      '- one',
      '- two',
      '::',
      '',
      '::block{#b-bbb}',
      '- three',
      '- four',
      '::',
    ].join('\n'))
  })

  it('without block ids, drops the ids and their wrappers and nothing else', async () => {
    const body = [
      '# Title {#b-h1}',
      '',
      'See :doc{nid="42"}. {#b-aaa}',
      '',
      '::callout{type="info" #b-bbb}',
      '- one',
      '::',
      '',
      '::block{#b-ccc}',
      '- two',
      '::',
    ].join('\n')
    const { markdown } = await exportOkfBody(body, resolvers, { blockIds: false })

    expect(markdown).toBe([
      '# Title',
      '',
      'See [Getting started](/general/getting-started).',
      '',
      '::callout{type="info"}',
      '- one',
      '::',
      '',
      '- two',
    ].join('\n'))
  })
})
