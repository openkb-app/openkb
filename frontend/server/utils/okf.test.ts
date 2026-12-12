import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { buildOkfDocument, lowerOkfBody, okfFrontmatter, okfTrust, type OkfFileRef, type OkfPageInput, type OkfResolvers } from './okf'
import { NO_ACTOR_NAMES, type BlockMetaMap } from '#shared/page-blocks'
import { parseMarkdownToComarkTree, parseMarkdownToDoc, serializeDocToMarkdown } from '#shared/comark/markdown-engine'
import type { FieldSpec } from '#shared/entity-fields'

const FILE = '0f8c4c2e-1111-4111-8111-111111111111'
const AGENT = '7a1d6c1e-2222-4222-8222-222222222222'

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
  href: (page, block) => `https://kb.example${page.path}${block ? `#${block}` : ''}`,
}

/** Lowers a body and returns its markdown. */
async function lowerToMarkdown(body: string): Promise<string> {
  return (await lowerOkfBody(body, resolvers)).markdown
}

describe('lowerOkfBody', () => {
  it('drops block ids and keeps CommonMark and GFM tables as they are', async () => {
    const markdown = await lowerToMarkdown([
      'Some **bold** text. {#b-aaa}',
      '',
      '## Heading {#b-bbb}',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '```js',
      'const x = 1',
      '```',
    ].join('\n'))

    expect(markdown).not.toContain('{#')
    expect(markdown).toContain('Some **bold** text.')
    expect(markdown).toContain('## Heading')
    expect(markdown).toMatch(/\| a +\| b +\|/)
    expect(markdown).toContain('```js\nconst x = 1\n```')
  })

  it('writes a document link as a link to the page, and as its words where the reader may not see it', async () => {
    const markdown = await lowerToMarkdown('See :doc[the guide]{nid="42" block="b-1"} and :doc[secret]{nid="99"}.')

    expect(markdown).toBe('See [the guide](https://kb.example/general/getting-started#b-1) and secret.')
  })

  it('writes citations as footnotes whose targets are the sources, the version dropped', async () => {
    const { markdown, sources } = await lowerOkfBody(
      'A claim.:citation{nid="42" block="b-2" v="abc"} Another.:citation{url="https://example.com/x"} Again.:citation{nid="42" block="b-2" v="def"}',
      resolvers,
    )

    expect(sources).toEqual([
      { id: 'getting-started-b-2', resource: 'https://kb.example/general/getting-started#b-2', title: 'Getting started' },
      { id: 'example.com', resource: 'https://example.com/x', title: 'example.com' },
    ])
    expect(markdown).toBe([
      'A claim.[^getting-started-b-2] Another.[^example.com] Again.[^getting-started-b-2]',
      '',
      '[^getting-started-b-2]: [Getting started](https://kb.example/general/getting-started#b-2)',
      '[^example.com]: [example.com](https://example.com/x)',
    ].join('\n'))
  })

  it('names the users a mention and a decision refer to', async () => {
    const markdown = await lowerToMarkdown([
      'Ask :mention{uid="3"}.',
      '',
      '::decision{title="Use X" status="accepted" date="2026-01-02" owner="3, 4" #b-fff}',
      'Because.',
      '::',
    ].join('\n'))

    expect(markdown).toBe([
      'Ask @Ada.',
      '',
      '> **Decision: Use X**',
      '>',
      '> Status: accepted · Date: 2026-01-02 · Owner: Ada, Bo',
      '>',
      '> Because.',
    ].join('\n'))
  })

  it('lowers block components to plain markdown', async () => {
    const markdown = await lowerToMarkdown([
      '::callout{type="warning" #b-eee}',
      'Careful.',
      '::',
      '',
      '::details{summary="More" #b-ggg}',
      'Hidden text.',
      '::',
      '',
      `::image{file="${FILE}" alt="Pic" #b-hhh}`,
      '::',
    ].join('\n'))

    expect(markdown).toBe([
      '> **Warning**',
      '>',
      '> Careful.',
      '',
      '**More**',
      '',
      'Hidden text.',
      '',
      '![Pic](https://cms.example/system/files/pic.png)',
    ].join('\n'))
  })

  it('lowers an infobox, an embed and a component nobody built', async () => {
    const markdown = await lowerToMarkdown([
      '::infobox{title="Facts" #b-iii}',
      'Ten.',
      '::',
      '',
      `::embed{file="${FILE}" title="The picture" description="As shot." #b-jjj}`,
      '::',
      '',
      '::foo{bar="baz" #b-kkk}',
      'Kept words.',
      '::',
    ].join('\n'))

    expect(markdown).toBe([
      '> **Facts**',
      '>',
      '> Ten.',
      '',
      '[The picture](https://cms.example/system/files/pic.png) — As shot.',
      '',
      'Kept words.',
    ].join('\n'))
  })

  it('writes no MDC syntax: unknown tags give way to their words, attributes CommonMark cannot hold go', async () => {
    const markdown = await lowerToMarkdown([
      'A :badge[new]{color="red"} [styled]{.cls} [link](https://example.com){target="_blank"} and <sub>x</sub>.',
      '',
      '## Heading {#h-1}',
      '',
      '```js [file.js] {1}',
      'x',
      '```',
      '',
      '- [x] done',
      '',
      '| a | b |',
      '|:-|-:|',
      '| 1 | 2 |',
    ].join('\n'))

    expect(markdown).toBe([
      'A new styled [link](https://example.com) and <sub>x</sub>.',
      '',
      '## Heading',
      '',
      '```js',
      'x',
      '```',
      '',
      '- [x] done',
      '',
      '| a   | b   |',
      '| :-- | --: |',
      '| 1   | 2   |',
    ].join('\n'))
  })

  it('drops the raw HTML the read page drops', async () => {
    const markdown = await lowerToMarkdown('Text <script>alert(1)</script><iframe src="https://x"></iframe> and <b>bold</b>.')

    expect(markdown).toBe('Text  and <b>bold</b>.')
  })

  it('keeps an inline file inline: an attachment in a paragraph, an image in a table cell', async () => {
    const markdown = await lowerToMarkdown([
      `See :attachment[the picture]{file="${FILE}"} here.`,
      '',
      '| pic |',
      '|---|',
      `| :image{file="${FILE}" alt="Pic"} |`,
    ].join('\n'))

    expect(markdown).toBe([
      'See [the picture](https://cms.example/system/files/pic.png) here.',
      '',
      '| pic                                              |',
      '| ------------------------------------------------ |',
      '| ![Pic](https://cms.example/system/files/pic.png) |',
    ].join('\n'))
  })
})

describe('okfTrust', () => {
  const names = { users: { 3: 'Ada', 4: 'Bo' }, agents: { [AGENT]: 'Claude Code' } }

  it('rolls the latest contribution up to generated, and current sign-offs up to verified', () => {
    const meta: BlockMetaMap = {
      'b-1': {
        'contributors': [{ uid: 3, agent: null, lastEdit: 1000 }],
        'review:peer': { uid: 4, at: 1100, vid: 1 },
      },
      'b-2': {
        'contributors': [{ uid: 3, agent: AGENT, lastEdit: 2000 }],
        'review:agent': { uid: 3, at: 2100, vid: 2 },
        'review:peer': { uid: 4, at: 2200, vid: 2 },
      },
    }

    expect(okfTrust(meta, names, null)).toEqual({
      generated: { 'by': 'claude-code/unknown', 'at': '1970-01-01T00:33:20Z', 'x-openkb-name': 'Ada via Claude Code' },
      verified: [
        { 'by': 'human:3', 'at': '1970-01-01T00:35:00Z', 'x-openkb-name': 'Ada' },
        { 'by': 'human:4', 'at': '1970-01-01T00:36:40Z', 'x-openkb-name': 'Bo' },
      ],
    })
  })

  it('leaves out sign-offs older than the last change, and keeps one made at the same second (OKF §5.3)', () => {
    const meta: BlockMetaMap = {
      'b-1': { 'contributors': [{ uid: 3, agent: null, lastEdit: 5000 }], 'review:agent': { uid: 3, at: 5000, vid: 2 } },
      'b-2': { 'contributors': [{ uid: 3, agent: null, lastEdit: 1000 }], 'review:peer': { uid: 4, at: 1100, vid: 1 } },
    }

    expect(okfTrust(meta, NO_ACTOR_NAMES, null)).toEqual({
      generated: { by: 'human:3', at: '1970-01-01T01:23:20Z' },
      verified: [{ by: 'human:3', at: '1970-01-01T01:23:20Z' }],
    })
  })

  it('names a write without an account as a process, not a person', () => {
    const meta: BlockMetaMap = { 'b-1': { contributors: [{ uid: 0, agent: null, lastEdit: 1000 }] } }

    expect(okfTrust(meta, NO_ACTOR_NAMES, null)).toEqual({
      generated: { by: 'process:openkb', at: '1970-01-01T00:16:40Z' },
    })
  })

  it('counts no removed block, and writes nothing for a page without a record or a changed time', () => {
    const meta: BlockMetaMap = {
      'b-1': { deleted: true, contributors: [{ uid: 3, agent: null, lastEdit: 9000 }] },
    }

    expect(okfTrust(meta, NO_ACTOR_NAMES, null)).toEqual({})
  })

  it('takes the changed time for a page without a sidecar record, by the process', () => {
    expect(okfTrust({}, NO_ACTOR_NAMES, 1000)).toEqual({
      generated: { by: 'process:openkb', at: '1970-01-01T00:16:40Z' },
    })
  })
})

describe('okfFrontmatter', () => {
  const specs: FieldSpec[] = [
    { key: 'type', name: 'field_kb_type', multiple: false, reference: false },
    { key: 'description', name: 'field_kb_description', multiple: false, reference: false },
    { key: 'owner', name: 'field_kb_owner', multiple: true, reference: true, entityType: 'user' },
    { key: 'tags', name: 'field_kb_tags', multiple: true, reference: true, entityType: 'taxonomy_term' },
  ]

  it('maps the fields to OKF keys, references to their labels, the rest to extension keys', () => {
    const values = {
      type: 'guide',
      description: 'How to start.',
      owner: [{ id: 'u-1', label: 'Ada' }],
      tags: [{ id: 't-1', label: 'onboarding' }, { id: 't-2', label: 'basics' }],
    }

    expect(okfFrontmatter('Getting started', specs, values, 'published')).toEqual({
      'type': 'guide',
      'title': 'Getting started',
      'description': 'How to start.',
      'tags': ['onboarding', 'basics'],
      'status': 'stable',
      'x-openkb-owner': ['Ada'],
    })
  })

  it('falls back to a type, and leaves empty fields out', () => {
    expect(okfFrontmatter('Notes', specs, { type: null, description: '', owner: [], tags: [] }, 'archived')).toEqual({
      type: 'Page',
      title: 'Notes',
      status: 'deprecated',
    })
  })
})

describe('buildOkfDocument', () => {
  it('writes the frontmatter as YAML above the body', async () => {
    const page: OkfPageInput = {
      title: 'Getting started',
      body: 'A claim.:citation{url="https://example.com/x"} {#b-1}',
      specs: [{ key: 'type', name: 'field_kb_type', multiple: false, reference: false }],
      values: { type: 'guide' },
      moderationState: 'published',
      blockMeta: { 'b-1': { contributors: [{ uid: 3, agent: null, lastEdit: 1000 }] } },
      names: { users: { 3: 'Ada' }, agents: {} },
      changed: 900,
    }

    const document = await buildOkfDocument(page, resolvers)
    const [, yaml, body] = document.split(/^---$/m)

    expect(parseYaml(yaml!)).toEqual({
      type: 'guide',
      title: 'Getting started',
      status: 'stable',
      generated: { 'by': 'human:3', 'at': '1970-01-01T00:16:40Z', 'x-openkb-name': 'Ada' },
      sources: [{ id: 'example.com', resource: 'https://example.com/x', title: 'example.com' }],
    })
    expect(body).toBe('\n\nA claim.[^example.com]\n\n[^example.com]: [example.com](https://example.com/x)\n')
  })
})

describe('lowerOkfBody with components kept', () => {
  /** Resolves a body's references, components kept, with page links as paths. */
  async function resolveToMarkdown(body: string): Promise<string> {
    const { markdown } = await lowerOkfBody(body, { ...resolvers, href: (page, block) => `${page.path}${block ? `#${block}` : ''}` }, { simplify: false })
    return markdown
  }

  /** Imports markdown as the editor does, then writes it as it is stored. */
  async function importAndStore(markdown: string): Promise<string> {
    return serializeDocToMarkdown(await parseMarkdownToDoc(markdown))
  }

  it('writes a page link\'s path beside its id, and the title where its label is empty', async () => {
    const markdown = await resolveToMarkdown('See :doc[the guide]{nid="42" block="b-1"} and :doc{nid="43"}. {#b-aaa}')

    expect(markdown).toBe('See :doc[the guide]{nid="42" block="b-1" href="/general/getting-started#b-1"} and :doc[Release notes]{nid="43" href="/general/release-notes" title="Release notes"}. {#b-aaa}')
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

  it('strips backslashes from resolved values, so a title cannot break out of its attribute', async () => {
    const hostile = '\'\\" href=javascript:alert(1) nid=5 x=\\'
    const { markdown } = await lowerOkfBody('See :doc{nid="42"} and :mention{uid="3"}. {#b-aaa}', {
      ...resolvers,
      pages: async () => ({ 42: { title: hostile, path: '/general/getting-started' } }),
      users: async () => ({ 3: hostile }),
    }, { simplify: false })
    const parsed = JSON.stringify(await parseMarkdownToComarkTree(markdown))
    const doc = /\["doc",(\{[^}]*\})/.exec(parsed)
    const mention = /\["mention",(\{[^}]*\})/.exec(parsed)

    expect(Object.keys(JSON.parse(doc![1]!)).sort()).toEqual(['href', 'nid', 'title'])
    expect(JSON.parse(doc![1]!)).toMatchObject({ nid: '42', href: 'https://kb.example/general/getting-started' })
    expect(Object.keys(JSON.parse(mention![1]!)).sort()).toEqual(['name', 'uid'])
    expect(JSON.parse(mention![1]!)).toMatchObject({ uid: '3' })
  })

  it('round-trips: export, import, export gives the same body; the import stores the page as it was', async () => {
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
      '```js',
      'const x = 1',
      '```',
    ].join('\n'))

    const exported = await resolveToMarkdown(stored)
    const imported = await importAndStore(exported)

    expect(exported).not.toBe(stored)
    expect(imported).toBe(stored)
    expect(await resolveToMarkdown(imported)).toBe(exported)
  })

  it('writes a body without references as it is stored', async () => {
    const stored = await importAndStore('Plain **text**, a [link](https://example.com). {#b-aaa}\n\n- one {#b-bbb}\n- two {#b-ccc}')

    expect(await resolveToMarkdown(stored)).toBe(stored)
  })
})
