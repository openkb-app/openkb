import { describe, it, expect, vi } from 'vitest'
import { blockProvenanceFrom, enrichCePage, pageAttachments, type CePage } from './drupal-ce-enrich'
import { serializeBlockMeta, type ActorNames, type BlockMetaMap } from '#shared/page-blocks'

const kbResponse = (): CePage => ({
  title: 'Hello',
  content: {
    element: 'node-kb-page',
    props: {
      nid: '42',
      title: 'Hello',
      // Shape produced by custom_elements' `raw` formatter on a text_long field.
      body: {
        value: '# Top heading\n\nIntro text.\n\n::callout{type="info"}\nInside callout.\n::\n',
        format: 'comark',
        processed: '<p>ignored drupal-rendered html</p>',
      },
    },
  },
})

describe('enrichCePage', () => {
  it('parses content.props.body into the comark tree for kb_page responses', async () => {
    const out = await enrichCePage(kbResponse())
    const body = out.content?.props?.bodyTree as Array<[string, Record<string, unknown>, ...unknown[]]>
    expect(body[0]?.[0]).toBe('h1')
    expect(JSON.stringify(body[0])).toContain('Top heading')
    const callout = body.find(node => node[0] === 'callout')
    expect(callout?.[1]).toMatchObject({ type: 'info' })
  })

  it('drops the markdown from props once consumed', async () => {
    const out = await enrichCePage(kbResponse())
    expect(out.content?.props).not.toHaveProperty('body')
    expect(out.content?.props).toMatchObject({ nid: '42', title: 'Hello' })
  })

  it('returns the response unchanged when props.body is missing', async () => {
    const page: CePage = {
      content: { element: 'node-kb-page', props: { nid: '1', title: 't' } },
    }
    expect(await enrichCePage(page)).toEqual(page)
  })

  it('returns the response unchanged for empty markdown', async () => {
    const page: CePage = {
      content: { element: 'node-kb-page', props: { nid: '1', body: { value: '   \n' } } },
    }
    expect(await enrichCePage(page)).toEqual(page)
  })

  it('also accepts a bare-string body (backwards-compat with markdown_raw-style emitters)', async () => {
    const page: CePage = {
      content: { element: 'node-kb-page', props: { body: '# H' } },
    }
    const out = await enrichCePage(page)
    expect(out.content?.props?.bodyTree).toBeDefined()
    expect(out.content?.props).not.toHaveProperty('body')
  })

  it('filters the tree by the allowed list it is handed', async () => {
    const page = kbResponse()
    page.content!.props!.body = { value: '<span style="position:fixed">overlay</span>\n' }
    const out = await enrichCePage(page, {}, { p: {}, span: {} })
    expect(JSON.stringify(out.content?.props?.bodyTree)).not.toContain('position:fixed')
  })

  it('passes through non-kb_page responses untouched', async () => {
    const other: CePage = {
      content: { element: 'node-page', props: { body: { value: 'leave me alone' } }, slots: { body: ['x'] } },
    }
    expect(await enrichCePage(other)).toEqual(other)
  })
})

describe('enrichCePage frontmatter', () => {
  it('adds sources for the citations the reader may see, as the last key of Drupal\'s keys', async () => {
    const page = kbResponse()
    page.content!.props!.body = { value: 'A.:citation{nid="42" block="b-2"} B.:citation{nid="99"} {#b-1}\n' }
    page.content!.props!.frontmatter = JSON.stringify({ type: 'guide', title: 'Hello', status: 'stable' })
    const drupalFetchWithAuth = vi.fn()
    vi.doMock('./doc-links', async original => ({
      ...await original<typeof import('./doc-links')>(),
      resolveCiteNids: async (_auth: unknown, nids: number[]) => Object.fromEntries(nids.filter(nid => nid === 42).map(nid => [nid, { title: 'Guide', path: '/wiki/guide', versions: {} }])),
    }))
    vi.doMock('./drupal', async original => ({ ...await original<typeof import('./drupal')>(), drupalFetchWithAuth }))
    vi.resetModules()
    const { enrichCePage: enrich } = await import('./drupal-ce-enrich')
    const out = await enrich(page, { Cookie: 'SESS=reader' }, undefined, [], 'https://kb.example')
    vi.doUnmock('./doc-links')
    vi.doUnmock('./drupal')

    expect(out.content?.props?.frontmatter).toEqual({
      type: 'guide',
      title: 'Hello',
      status: 'stable',
      sources: [
        { id: 'guide-b-2', resource: 'https://kb.example/wiki/guide#b-2', title: 'Guide' },
        { id: 'node-99', resource: 'https://kb.example/node/99' },
      ],
    })
  })
})

const CLAUDE_AGENT = 'c1a0de00-0000-4000-8000-000000000001'

/** The current names Drupal ships beside the sidecar. */
const NAMES: ActorNames = {
  users: { 3: 'fago', 7: 'reviewer', 9: 'signer' },
  agents: { [CLAUDE_AGENT]: 'Claude' },
}

/** A sidecar as Drupal's presave writes it: one block written, one signed off. */
function sidecar(): BlockMetaMap {
  return {
    'b-1': {
      contributors: [
        { uid: 3, agent: null, lastEdit: 1000 },
        { uid: 3, agent: CLAUDE_AGENT, lastEdit: 2000 },
      ],
      'pending:peer': { by: [3], ok: [] },
    },
    'b-2': {
      contributors: [{ uid: 7, agent: null, lastEdit: 500 }],
      'review:peer': { uid: 9, at: 3000, vid: 12 },
    },
  }
}

describe('blockProvenanceFrom', () => {
  it('orders contributors by last edit, most recent first', () => {
    const out = blockProvenanceFrom(serializeBlockMeta(sidecar()), NAMES)
    expect(out['b-1']!.contributors.map(c => c.lastEdit)).toEqual([2000, 1000])
  })

  it('keeps a human and the same human via an agent as separate contributors', () => {
    const out = blockProvenanceFrom(serializeBlockMeta(sidecar()), NAMES)
    expect(out['b-1']!.contributors.map(c => c.via)).toEqual(['Claude', null])
  })

  it('carries the sign-off through verbatim, and names the revision it covers', () => {
    const out = blockProvenanceFrom(serializeBlockMeta(sidecar()), NAMES)

    expect(out['b-2']!.review.peer).toMatchObject({ uid: 9, name: 'signer', at: 3000, vid: 12 })
    expect(out['b-2']!.pending).toEqual([])
  })

  it('carries the pending flags through as the blocks the page still owes', () => {
    const out = blockProvenanceFrom(serializeBlockMeta(sidecar()), NAMES)

    expect(out['b-1']!.pending).toEqual(['peer'])
  })

  it('drops an entry that attributes nobody and owes nothing', () => {
    expect(blockProvenanceFrom(serializeBlockMeta({ 'b-1': { contributors: [] } }), NAMES)).toEqual({})
  })

  it('yields an empty map for an unstored / unparseable sidecar', () => {
    expect(blockProvenanceFrom(null, NAMES)).toEqual({})
    expect(blockProvenanceFrom('', NAMES)).toEqual({})
    expect(blockProvenanceFrom('not json', NAMES)).toEqual({})
  })
})

describe('enrichCePage — block provenance', () => {
  function withSidecar(): CePage {
    const page = kbResponse()
    page.content!.props!.blockMeta = { value: serializeBlockMeta(sidecar()), names: NAMES }
    return page
  }

  it('exposes the derived sidecar on content.props.blockProvenance', async () => {
    const out = await enrichCePage(withSidecar())
    expect(Object.keys(out.content!.props!.blockProvenance!)).toEqual(['b-1', 'b-2'])
    expect(out.content!.props!.blockProvenance!['b-1']!.contributors[0]).toMatchObject({ name: 'fago' })
  })

  it('drops the raw field once consumed', async () => {
    const out = await enrichCePage(withSidecar())
    expect(out.content?.props).not.toHaveProperty('blockMeta')
  })

  it('omits the key entirely when the page has no provenance', async () => {
    const out = await enrichCePage(kbResponse())
    expect(out.content?.props).not.toHaveProperty('blockProvenance')
  })

  it('accepts a bare-string sidecar as well as the raw field-item assoc', async () => {
    const page = kbResponse()
    page.content!.props!.blockMeta = serializeBlockMeta(sidecar())
    const out = await enrichCePage(page)
    expect(out.content!.props!.blockProvenance).toHaveProperty('b-1')
  })

  it('keys the provenance by the same ids the rendered tree carries', async () => {
    const page = kbResponse()
    page.content!.props!.body = { value: '# Top {#b-1}\n\nIntro. {#b-2}\n' }
    page.content!.props!.blockMeta = { value: serializeBlockMeta(sidecar()), names: NAMES }
    const out = await enrichCePage(page)
    const tree = out.content!.props!.bodyTree as Array<[string, Record<string, unknown>]>
    const ids = tree.map(node => node[1]?.id)
    for (const id of Object.keys(out.content!.props!.blockProvenance!)) {
      expect(ids).toContain(id)
    }
  })
})

describe('pageAttachments', () => {
  const file = (name: string, fid: number) => ({ fid, url: `/system/files/${name}`, name, size: 1, mime: 'text/html', owner: null, created: null })
  const resolved = { a: file('a.html', 1), b: file('b.pdf', 2), c: file('c.txt', 3) }

  it('lists each file by its UUID, not its file ID', () => {
    expect(pageAttachments(['b'], [], [], resolved)).toEqual([{ ...resolved.b, id: 'b', description: null }])
  })

  it('leaves out a hidden field file, also when the text embeds it as ::attachment', () => {
    const tree = [['attachment', { file: 'a' }], ['attachment', { file: 'c', description: 'Notes' }]]
    expect(pageAttachments(['a', 'b'], ['a'], tree, resolved).map(entry => entry.id)).toEqual(['b', 'c'])
  })

  it('keeps a file only the text embeds', () => {
    const tree = [['p', {}, ['attachment', { file: 'c' }]]]
    expect(pageAttachments([], [], tree, resolved).map(entry => entry.id)).toEqual(['c'])
  })
})

describe('enrichCePage file names', () => {
  it('shows a file under its name on this page, in the text and the list', async () => {
    const A = '11111111-2222-4333-8444-555555555555'
    const page = kbResponse()
    page.content!.props!.body = { value: `::attachment{file="${A}"}\n::\n` }
    page.content!.props!.attachments = [{ uuid: A, display: true, name: 'Annual report' }]
    const resolved = { [A]: { url: '/system/files/report.pdf', name: 'report.pdf', size: 1, mime: 'application/pdf', owner: null, created: null } }
    vi.doMock('./files', async original => ({ ...await original<typeof import('./files')>(), resolveFileUuids: async (_auth: unknown, uuids: string[]) => Object.fromEntries(uuids.map(uuid => [uuid, resolved[uuid as typeof A]])) }))
    vi.resetModules()
    const { enrichCePage: enrich } = await import('./drupal-ce-enrich')
    const out = await enrich(page)
    expect(out.content?.props?.pageFiles?.map(file => file.name)).toEqual(['Annual report'])
    expect(JSON.stringify(out.content?.props?.bodyTree)).toContain('"name":"Annual report"')
    vi.doUnmock('./files')
  })
})

describe('enrichCePage user names', () => {
  /** Enriches a page with one decision owned by uids 7 and 99. */
  async function enrichDecision(drupalFetchWithAuth: (...a: unknown[]) => Promise<unknown>) {
    const page = kbResponse()
    page.content!.props!.body = { value: '::decision{owner="7, 99"}\nA.\n::\n' }
    vi.doMock('./drupal', async original => ({ ...await original<typeof import('./drupal')>(), drupalFetchWithAuth }))
    vi.resetModules()
    const { enrichCePage: enrich } = await import('./drupal-ce-enrich')
    const out = await enrich(page, { Cookie: 'SESS=reader' })
    vi.doUnmock('./drupal')
    return out
  }

  it('names the users of a user list under the reader\'s carrier, beside the document links', async () => {
    const drupalFetchWithAuth = vi.fn(async () => ({ users: [{ uid: 7, name: 'Avery Quinn' }] }))
    const out = await enrichDecision(drupalFetchWithAuth)
    const decision = (out.content?.props?.bodyTree as Array<[string, Record<string, unknown>]>).find(node => node[0] === 'decision')
    expect(decision?.[1]).toMatchObject({ owner: '7, 99', userNames: { 7: 'Avery Quinn' } })
    expect(drupalFetchWithAuth).toHaveBeenCalledExactlyOnceWith({ Cookie: 'SESS=reader' }, '/openkb/users?uids=7%2C99', expect.anything())
  })

  it('renders the page without names when the lookup fails', async () => {
    const drupalFetchWithAuth = vi.fn(async () => {
      throw new Error('503')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const out = await enrichDecision(drupalFetchWithAuth)
    const decision = (out.content?.props?.bodyTree as Array<[string, Record<string, unknown>]>).find(node => node[0] === 'decision')
    expect(decision?.[1]).toMatchObject({ owner: '7, 99' })
    expect(decision?.[1]).not.toHaveProperty('userNames')
  })
})
