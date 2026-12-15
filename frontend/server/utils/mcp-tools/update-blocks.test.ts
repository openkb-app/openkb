import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  connect,
  resetMocks,
  refusalFromTheCasCheck,
  drupalMock,
  drupalToolsMock,
  toolManifestMock,
  hocuspocusMock,
  pageExportMock,
  kbReadMock,
  sessionRouterMock,
  getKbPage,
  routeAgentEdit,
  STALE,
  findKbPageByPath,
  fetchCeNode,
  fetchCePageFollowingRedirects,
} from '../mcp-server.test-harness'
import { StaleBlockError, UnanchoredBlockError, UnchainedBlockError } from '../agent-peer'

/**
 * updateBlocks, driven through a real MCP client. Listing caches the output
 * schema, which is what makes the client validate the results below — a
 * refusal is part of the contract, not prose beside it.
 */

vi.mock('../kb-read', () => kbReadMock)
vi.mock('../drupal', () => drupalMock)
vi.mock('../session-router', importOriginal => sessionRouterMock(importOriginal))
vi.mock('../hocuspocus', () => hocuspocusMock)
vi.mock('../page-export', () => pageExportMock)
vi.mock('../drupal-tools', () => drupalToolsMock)
vi.mock('../tool-manifest', () => toolManifestMock)

describe('updateBlocks', () => {
  beforeEach(resetMocks)

  it('updateBlocks answers the version it wrote, and the next edit chains on it', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-0d53e244': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    const first = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-0d53e244', expect: 'c070666432ee', markdown: 'One.' }] },
    })
    const written = (first.structuredContent as any).applied.blocks
    expect(written).toEqual({ 'b-0d53e244': '05b561c1ae22' })

    await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-0d53e244', expect: written['b-0d53e244'], markdown: 'Two.' }] },
    })

    expect(routeAgentEdit).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' },
      { blocks: [{ id: 'b-0d53e244', expect: '05b561c1ae22', markdown: 'Two.' }] },
    )
    // The whole point: two edits to one block, and no read between them.
    expect(getKbPage).not.toHaveBeenCalled()
  })

  it('names the op at fault, so a caller need not bisect its own request', async () => {
    const { client } = await connect()

    const bad = await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [
          { id: 'b-0d53e244', markdown: 'Fine.' },
          { after: 'b-0d53e244' },
          { id: 'b-0d53e244', markdown: 'Also fine.' },
        ],
      },
    })

    expect((bad.content as any[])[0].text).toContain('blocks[1]')
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('refuses a misspelt key inside an op, rather than dropping it', async () => {
    const { client } = await connect()
    await client.listTools()

    // `expects` reads as a version guard and is not one: dropped silently, the
    // op would overwrite whatever the block holds now.
    const bad = await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [{ id: 'b-0d53e244', expects: 'c070666432ee', markdown: 'One.' }],
      },
    })

    expect(bad.isError).toBe(true)
    expect((bad.content as any[])[0].text).toContain('blocks[0].expects')
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('names a block text was lost from, with what it holds now', async () => {
    const written = { 'b-1': { stored: 'Price {#b-1}', textChanged: true } }
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'joined',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-1': '05b561c1ae22' }, written, unchanged: [], removed: [] },
    })
    const { client } = await connect()

    const res = await client.callTool({ name: 'updateBlocks', arguments: { path: 'intro', blocks: [{ id: 'b-1', expect: 'v', markdown: 'Price {"a": 1}' }] } })

    expect(res.isError).toBeFalsy()
    expect((res.structuredContent as any).applied.written).toEqual(written)
    expect((res.content as any[])[0].text).toContain('compare and rewrite a block if text is missing:\n- b-1 stored as:\nPrice {#b-1}')
  })

  it('takes an anchorless op that chains after the one before it', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: {}, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()

    const blocks = [{ after: 'b-0d53e244', markdown: 'One.' }, { markdown: 'Two.' }]
    const res = await client.callTool({ name: 'updateBlocks', arguments: { path: 'intro', blocks } })

    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' }, { blocks },
    )
  })

  it('sends an anchorless first op on to the session — an empty page has nothing to name', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-9f21': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()

    const blocks = [{ markdown: 'The first block of an empty page.' }]
    const res = await client.callTool({ name: 'updateBlocks', arguments: { path: 'intro', blocks } })

    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' }, { blocks },
    )
  })

  it('reports the session\'s refusal of an anchorless op on a page that holds blocks', async () => {
    routeAgentEdit.mockRejectedValue(new UnanchoredBlockError(0))
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ markdown: 'orphan' }] },
    })

    expect(res.isError).toBe(true)
    expect((res.content as any[])[0].text).toBe(
      'blocks[0] needs one of id / after / before — no op precedes it to chain after.',
    )
  })

  it('reports the session\'s refusal of an op chaining after one that wrote nothing', async () => {
    routeAgentEdit.mockRejectedValue(new UnchainedBlockError(1))
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-1', markdown: '' }, { markdown: 'orphan' }] },
    })

    expect(res.isError).toBe(true)
    expect((res.content as any[])[0].text).toBe(
      'blocks[1] chains after blocks[0], which wrote no block to follow.',
    )
  })

  it('rejects a write result that reports block ids without their versions', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: ['b-0d53e244'], written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    await expect(client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-0d53e244', markdown: 'One.' }] },
    })).rejects.toThrow(/output schema/)
  })

  it('a stale write comes back as the conflicts the output schema declares', async () => {
    const refusal = await refusalFromTheCasCheck()
    routeAgentEdit.mockRejectedValue(refusal)
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-1', expect: STALE, markdown: 'agent rewrite' }] },
    })

    expect(res.isError).toBe(true)
    expect(res.structuredContent).toEqual({
      ok: false,
      message: refusal.message,
      conflicts: [{
        index: 0,
        id: 'b-1',
        expected: STALE,
        version: expect.stringMatching(/^[\da-f]{12}$/),
        markdown: 'first {#b-1}',
      }],
    })
    // Everything the retry needs is in the payload — no second read.
    expect(getKbPage).not.toHaveBeenCalled()
  })

  it('the refusal schema is enforced: a conflict missing what a retry needs is refused', async () => {
    routeAgentEdit.mockRejectedValue(
      new StaleBlockError([{ index: 0, id: 'b-1', expected: STALE, markdown: 'first {#b-1}' } as never]),
    )
    const { client } = await connect()
    await client.listTools()

    await expect(client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-1', expect: STALE, markdown: 'agent rewrite' }] },
    })).rejects.toThrow(/output schema/)
  })
  it('hands the session markdown the parser reads as the model\'s text', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-1': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [{ id: 'b-1', markdown: 'Wiki & AI, 5 < 6, <span>x</span>\n\n```\ncode & fence\n```' }],
      },
    })

    // Only the tag the parser would otherwise swallow is encoded (ADR 0014);
    // the rest is text to it already, and code stays verbatim.
    expect(routeAgentEdit.mock.calls[0]![3]).toEqual({
      blocks: [{
        id: 'b-1',
        markdown: 'Wiki & AI, 5 < 6, &lt;span>x&lt;/span>\n\n```\ncode & fence\n```',
      }],
    })
  })

  it('refuses a fence its component refuses, naming the op, line and column', async () => {
    const { client } = await connect()
    await client.listTools()

    const bad = await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [
          { id: 'b-1', markdown: 'Fine.' },
          { after: 'b-1', markdown: '```stub\none\ntw!o\n```' },
        ],
      },
    })

    expect(bad.isError).toBe(true)
    const errors = (bad.structuredContent as any).errors
    expect(Object.keys(errors)).toEqual(['blocks[1]'])
    expect(errors['blocks[1]']).toEqual(['Sketch (Stub): Line 2, column 3: Unexpected "!"'])
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('hands a served mark tag back to the session as a tag, so a block read and written back is unchanged', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-1': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()
    const markdown = 'alpha <u>gamma</u> a<strong>.x</strong>b a<em>.x</em>b a<del>.x</del>b {#b-1}'

    await client.callTool({ name: 'updateBlocks', arguments: { path: 'intro', blocks: [{ id: 'b-1', markdown }] } })

    expect(routeAgentEdit.mock.calls[0]![3]).toEqual({ blocks: [{ id: 'b-1', markdown }] })
  })

  it('hands a fence that passes the check to the session byte for byte', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-1': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()
    const markdown = '```stub\na < b & c\n```'

    await client.callTool({ name: 'updateBlocks', arguments: { path: 'intro', blocks: [{ id: 'b-1', markdown }] } })

    expect(routeAgentEdit.mock.calls[0]![3]).toEqual({ blocks: [{ id: 'b-1', markdown }] })
  })

  it('a conflict hands back the block as text, ready to re-apply', async () => {
    routeAgentEdit.mockRejectedValue(new StaleBlockError([{
      index: 0,
      id: 'b-1',
      expected: STALE,
      version: '28de1f57b3d1',
      markdown: 'Wiki &amp; AI {#b-1}',
    }]))
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-1', expect: STALE, markdown: 'agent rewrite' }] },
    })

    expect((res.structuredContent as any).conflicts[0].markdown).toBe('Wiki & AI {#b-1}')
    expect((res.content as any[])[0].text).toContain('Wiki & AI {#b-1}')
  })

  it('refuses a write that changed nothing, naming the block, so it cannot read as success', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 39,
      entry: 'joined',
      observers: 1,
      people: [],
      applied: { fields: [], blocks: {}, written: {}, unchanged: ['b-4a5e25ad'], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-4a5e25ad', expect: '0334cc92e636', markdown: 'As read.' }] },
    })

    const message = 'Nothing changed: block b-4a5e25ad already holds exactly this markdown. '
      + 'If you meant to change it, send the changed markdown.'
    expect(res.isError).toBe(true)
    expect((res.content as any[])[0].text).toBe(message)
    expect(res.structuredContent).toEqual({ ok: false, message, nid: 39, unchanged: ['b-4a5e25ad'] })
  })

  it('makes no request after the write, by path or by node id', async () => {
    const afterWrite: string[] = []
    let written = false
    routeAgentEdit.mockImplementation(async () => {
      written = true
      return { nid: 7, entry: 'joined', observers: 0, people: [], applied: { fields: [], blocks: { 'b-1': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] } }
    })
    findKbPageByPath.mockImplementation(async () => {
      if (written) afterWrite.push('findKbPageByPath')
      return { id: 'n-1', nid: 7, path: 'intro' }
    })
    getKbPage.mockImplementation(async () => {
      if (written) afterWrite.push('getKbPage')
    })
    fetchCeNode.mockImplementation(async () => {
      if (written) afterWrite.push('fetchCeNode')
      return { page: { path: '/intro' } }
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (written) afterWrite.push('fetch')
      return new Response()
    })
    try {
      const { client } = await connect()
      await client.listTools()
      const blocks = [{ id: 'b-1', expect: '0334cc92e636', markdown: 'Changed.' }]

      for (const target of [{ path: 'intro' }, { nid: 7 }]) {
        written = false
        const res = await client.callTool({ name: 'updateBlocks', arguments: { ...target, blocks } })
        expect(res.isError).toBeFalsy()
        expect(res.structuredContent).toMatchObject({ ok: true, nid: 7 })
      }
      expect(afterWrite).toEqual([])
    }
    finally {
      fetchSpy.mockRestore()
    }
  })

  it('looks up every site path: a page under a renamed space or at /node/<nid> becomes a doc link, a path to no page stays', async () => {
    const pages: Record<string, { read: { page: { nid: number, title: string } }, redirected: boolean }> = {
      '/okb826-old-handbook/leave': { read: { page: { nid: 9, title: 'Leave' } }, redirected: false },
      '/node/5': { read: { page: { nid: 5, title: 'Five' } }, redirected: false },
    }
    fetchCePageFollowingRedirects.mockImplementation(async (_event: unknown, path: string) => pages[path] ?? null)
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-4a5e25ad', markdown: '[admin](/admin/content), [node](/node/5) and [leave](/okb826-old-handbook/leave).' }] },
    })

    expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
    expect(fetchCePageFollowingRedirects).toHaveBeenCalledTimes(3)
    expect(routeAgentEdit).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.anything(),
      { blocks: [{ id: 'b-4a5e25ad', markdown: '[admin](/admin/content), :doc[node]{nid="5"} and :doc[leave]{nid="9"}.' }] },
    )
  })

  it('writes a path that redirects to a page as a doc link of that page, and names the redirect once', async () => {
    fetchCePageFollowingRedirects.mockImplementation(async (_event: unknown, path: string) =>
      path === '/handbook/holidays' ? { read: { page: { nid: 9, title: 'Leave', path: '/handbook/leave' } }, redirected: true } : null)
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [
          { id: 'b-4a5e25ad', markdown: 'See [holidays](/handbook/holidays).' },
          { after: 'b-4a5e25ad', markdown: 'Again [holidays](/handbook/holidays).' },
        ],
      },
    })

    expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.anything(),
      {
        blocks: [
          { id: 'b-4a5e25ad', markdown: 'See :doc[holidays]{nid="9"}.' },
          { after: 'b-4a5e25ad', markdown: 'Again :doc[holidays]{nid="9"}.' },
        ],
      },
    )
    expect((res.structuredContent as { warnings: string[] }).warnings).toEqual([
      'The link "/handbook/holidays" redirects to the page "Leave" (/handbook/leave); stored as a link to that page.',
    ])
  })

  it('keeps a path the lookup answers 403 for a plain link', async () => {
    fetchCePageFollowingRedirects.mockRejectedValue(Object.assign(new Error('forbidden'), { statusCode: 403 }))
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-4a5e25ad', markdown: 'See [holidays](/handbook/holidays).' }] },
    })

    expect(res.isError, JSON.stringify(res.content)).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), expect.anything(),
      { blocks: [{ id: 'b-4a5e25ad', markdown: 'See [holidays](/handbook/holidays).' }] },
    )
  })

  it('refuses the write when a site-path lookup fails', async () => {
    fetchCePageFollowingRedirects.mockRejectedValue(Object.assign(new Error('boom'), { statusCode: 500 }))
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-4a5e25ad', markdown: '[admin](/admin/content).' }] },
    })

    expect(res.isError).toBe(true)
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('answers a changed block as updated', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 39,
      entry: 'joined',
      observers: 1,
      people: [],
      applied: { fields: [], blocks: { 'b-4a5e25ad': '05b561c1ae22' }, written: {}, unchanged: [], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-4a5e25ad', expect: '0334cc92e636', markdown: 'Changed.' }] },
    })

    expect(res.isError).toBeFalsy()
    expect((res.content as any[])[0].text).toBe(
      'Updated node 39 — blocks: b-4a5e25ad@05b561c1ae22; left to the live session (1 editor(s) connected).',
    )
    expect(res.structuredContent).not.toHaveProperty('unchanged')
  })

  it('names the changed and the unchanged blocks of a mixed write apart', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 39,
      entry: 'joined',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: { 'b-2': '05b561c1ae22' }, written: {}, unchanged: ['b-1', 'b-3'], removed: [] },
    })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: {
        path: 'intro',
        blocks: [
          { id: 'b-1', expect: '0334cc92e636', markdown: 'As read.' },
          { id: 'b-2', expect: '0334cc92e637', markdown: 'Changed.' },
          { id: 'b-3', expect: '0334cc92e638', markdown: 'As read too.' },
        ],
      },
    })

    expect(res.isError).toBeFalsy()
    expect((res.content as any[])[0].text).toBe(
      'Updated node 39 — blocks: b-2@05b561c1ae22; left to your open session, which persists it. '
      + 'Not changed: blocks b-1, b-3 already hold exactly this markdown.',
    )
    expect((res.structuredContent as any).applied.blocks).toEqual({ 'b-2': '05b561c1ae22' })
    expect((res.structuredContent as any).unchanged).toEqual(['b-1', 'b-3'])
  })

  it('names a block removed by empty markdown as removed, not as nothing changed', async () => {
    routeAgentEdit.mockResolvedValue({
      nid: 39,
      entry: 'joined',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: {}, written: {}, unchanged: [], removed: ['b-1'] },
    })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({
      name: 'updateBlocks',
      arguments: { path: 'intro', blocks: [{ id: 'b-1', expect: '0334cc92e636', markdown: '' }] },
    })

    expect(res.isError).toBeFalsy()
    expect((res.content as any[])[0].text).toBe(
      'Updated node 39 — removed blocks: b-1; left to your open session, which persists it.',
    )
    expect((res.structuredContent as any).applied).toEqual({ fields: [], blocks: {}, removed: ['b-1'] })
  })
})
