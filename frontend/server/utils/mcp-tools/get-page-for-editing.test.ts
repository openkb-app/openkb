import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap'
import { editorSchema } from '#shared/editor/schema'
import { presenceCarrier, publishAwareness, type AwareDoc } from '../agent-awareness'
import {
  connect,
  resetMocks,
  drupalMock,
  drupalToolsMock,
  toolManifestMock,
  hocuspocusMock,
  pageExportMock,
  kbReadMock,
  sessionRouterMock,
  EVENT,
  PAGE,
  fetchFrontmatterSchema,
  getKbPage,
  joinAgentSession,
} from '../mcp-server.test-harness'

/**
 * getPageForEditing, driven through a real MCP client. The read layer and the
 * schema fetch are mocked; this asserts the tool contract, the
 * schema-follows-the-form property, and how a refused read is shaped.
 */

vi.mock('../kb-read', () => kbReadMock)
vi.mock('../drupal', () => drupalMock)
vi.mock('../session-router', importOriginal => sessionRouterMock(importOriginal))
vi.mock('../hocuspocus', () => ({ ...hocuspocusMock, useAgentRouter: () => live.gate }))
vi.mock('../page-export', () => pageExportMock)
vi.mock('../session-read', () => ({ loadedDocument: async () => live.doc }))

/** The page's live session, when a case opens one, and the gate it is behind. */
const live = vi.hoisted(() => ({
  doc: null as unknown,
  gate: {
    fetchIdentity: async () => ({ uid: 7, name: 'fago', via: 'Claude', agent: null, scopes: ['agent_write'] }),
    checkNodeAccess: async () => ({ allowed: true, denied: [] as string[] }),
  },
}))

/** A live document with editor1's caret in b-1. */
function docWithEditor(): AwareDoc {
  const doc = prosemirrorJSONToYDoc(editorSchema, {
    type: 'doc',
    content: [{ type: 'paragraph', attrs: { id: 'b-1' }, content: [{ type: 'text', text: 'Hello' }] }],
  } as never, 'default') as AwareDoc
  doc.awareness = new Awareness(doc)
  doc.awareness.setLocalState(null)
  const block = doc.getXmlFragment('default').get(0) as Y.XmlElement
  const caret = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(block.get(0) as Y.XmlText, 1))
  publishAwareness(doc, presenceCarrier(41), 41, { user: { name: 'editor1', uid: 4 }, cursor: { anchor: caret, head: caret } }, null)
  return doc
}
vi.mock('../drupal-tools', () => drupalToolsMock)
vi.mock('../tool-manifest', () => toolManifestMock)

describe('getPageForEditing', () => {
  beforeEach(() => {
    resetMocks()
    live.doc = null
  })

  it('documents `status` as the answer to whether a page is writable', async () => {
    // It is served only to an account that may edit (kb-read.ts), so its
    // presence already answers writability — the tool just has to say so.
    // No `permissions` field: nothing new is computed for this.
    const { client } = await connect()
    const tool = (await client.listTools()).tools.find(t => t.name === 'getPageForEditing')!

    const status = (tool.outputSchema as Record<string, any>).properties.status
    expect(status.description).toMatch(/presence is what tells you the page is writable/)
    expect((tool.outputSchema as Record<string, any>).properties).not.toHaveProperty('permissions')
  })

  it('getPageForEditing output schema tracks the frontmatter form (schema-follows)', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const tool = tools.find(t => t.name === 'getPageForEditing')!
    const frontmatter = (tool.outputSchema as Record<string, any>).properties.frontmatter
    // Exactly the exposed fields — no hardcoded list.
    expect(Object.keys(frontmatter.properties).sort()).toEqual(['description', 'owner'])
    // Each field is widened to also accept the projection's null-for-empty.
    expect(frontmatter.properties.description).toEqual({
      anyOf: [{ type: 'string', 'x-field-name': 'field_kb_description' }, { type: 'null' }],
    })
    // A field removed from the form disappears from the tool schema.
    fetchFrontmatterSchema.mockResolvedValue({
      type: 'object',
      properties: { description: { type: 'string', 'x-field-name': 'field_kb_description' } },
    })
    const { client: client2 } = await connect()
    const narrowed = (await client2.listTools()).tools.find(t => t.name === 'getPageForEditing')!
    expect(
      Object.keys((narrowed.outputSchema as Record<string, any>).properties.frontmatter.properties),
    ).toEqual(['description'])
  })

  it('getPageForEditing declares the page once — markdown, and no second body beside it', async () => {
    const { client } = await connect()
    const tool = (await client.listTools()).tools.find(t => t.name === 'getPageForEditing')!
    const output = tool.outputSchema as Record<string, any>
    expect(Object.keys(output.properties).sort())
      .toEqual(['comments', 'files', 'frontmatter', 'markdown', 'parent', 'path', 'people', 'status', 'title', 'versions'])
    expect(output.required).not.toContain('body')

    // Enforced, not merely undeclared: the schema is closed, so a second copy
    // of the body would be refused.
    getKbPage.mockResolvedValue({ ...PAGE, body: '# Intro {#b-1}' })
    await expect(client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } }))
      .rejects.toThrow(/output schema/)
  })

  it('getPageForEditing reports the moderation standing as data the schema declares', async () => {
    getKbPage.mockResolvedValue({
      ...PAGE,
      status: {
        draft_exists: true,
        blocks_pending: 1,
        pending: [{ block: 'b-1', change: 'changed', by: [], step: 'peer' }],
        can_publish: false,
      },
    })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect((res.structuredContent as any).status)
      .toEqual({
        draft_exists: true,
        blocks_pending: 1,
        pending: [{ block: 'b-1', change: 'changed', by: [], step: 'peer' }],
        can_publish: false,
      })
    // The status costs the moderation read, so the tool has to ask for it.
    expect(getKbPage).toHaveBeenCalledWith(
      EVENT,
      'intro',
      { version: 'working-copy', withStatus: true, withComments: true, withFiles: true },
    )
  })

  it('reports the parent page, so an agent can check where a page sits', async () => {
    getKbPage.mockResolvedValue({ ...PAGE, parent: { path: '/dx-marketing/brands', nid: 35 } })
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect((res.structuredContent as any).parent).toEqual({ path: '/dx-marketing/brands', nid: 35 })
  })

  it('reports a top-level page\'s parent as path "" and nid 0, as tool_api__get_page does', async () => {
    getKbPage.mockResolvedValue(PAGE)
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect((res.structuredContent as any).parent).toEqual({ path: '', nid: 0 })
  })

  it('a page without an editorial standing is still a valid page', async () => {
    // A reader who may not edit gets no status — the field is optional, not
    // a null the caller has to test for.
    getKbPage.mockResolvedValue(PAGE)
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect(res.isError).toBeFalsy()
    expect((res.structuredContent as any).status).toBeUndefined()
  })

  it('puts the agent in a page somebody has open, and not in one nobody has open', async () => {
    const release = vi.fn()
    joinAgentSession.mockResolvedValue({ session: {}, keepAlive: () => release, remainingMs: 60_000 })
    getKbPage.mockResolvedValue(PAGE)
    const { client } = await connect()
    await client.listTools()

    await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
    expect(joinAgentSession).not.toHaveBeenCalled()

    live.doc = docWithEditor()
    await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
    expect(joinAgentSession).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledOnce()
  })

  it('answers the read when joining the page fails', async () => {
    joinAgentSession.mockRejectedValue(new Error('collab down'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    getKbPage.mockResolvedValue(PAGE)
    live.doc = docWithEditor()
    const { client } = await connect()
    await client.listTools()

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect(res.isError).toBeFalsy()
    expect((res.structuredContent as any).markdown).toBe(PAGE.markdown)
  })

  it('the status schema is enforced: a half-answered standing is refused', async () => {
    getKbPage.mockResolvedValue({ ...PAGE, status: { draft_exists: true } })
    const { client } = await connect()
    await client.listTools()

    await expect(client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } }))
      .rejects.toThrow(/output schema/)
  })

  it('getPageForEditing returns the markdown and structured page', async () => {
    getKbPage.mockResolvedValue(PAGE)
    const { client } = await connect()
    // Listing caches the output schema, so the result below is validated
    // against it rather than eyeballed.
    await client.listTools()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
    expect(res.isError).toBeFalsy()
    expect((res.content as any[])[0].text).toContain('# Intro')
    expect((res.structuredContent as any).title).toBe('Intro')
    expect(getKbPage).toHaveBeenCalledWith(
      EVENT,
      'intro',
      { version: 'working-copy', withStatus: true, withComments: true, withFiles: true },
    )
  })

  it('reads the working copy, and offers no way to ask for anything else', async () => {
    // The split is the whole point (OKB-174): the published page is Drupal's
    // tool_api__get_page, so there is no revision to choose here and no input
    // that would choose one. What a reader may ask about is which
    // conversations it wants, not which revision.
    getKbPage.mockResolvedValue({ ...PAGE, markdown: '---\nsummary: Draft description.\n---\n\nDraft body. {#b-1}' })
    const { client } = await connect()
    const tool = (await client.listTools()).tools.find(t => t.name === 'getPageForEditing')!
    const input = tool.inputSchema as Record<string, any>
    expect(Object.keys(input.properties)).toEqual(['path', 'includeResolved'])
    expect(input.additionalProperties).toBe(false)

    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
    expect(res.isError).toBeFalsy()
    expect(getKbPage).toHaveBeenCalledWith(
      EVENT,
      'intro',
      { version: 'working-copy', withStatus: true, withComments: true, withFiles: true },
    )
  })

  it('getPageForEditing reports a missing page as a tool error, not a crash', async () => {
    getKbPage.mockResolvedValue(null)
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'nope' } })
    expect(res.isError).toBe(true)
    expect((res.content as any[])[0].text).toContain('nope')
  })

  it('tells a reader the page is read-only, not that a request failed', async () => {
    // The refusal is routine for every reader, so it names the state and the
    // way on rather than the status the read path answered with.
    getKbPage.mockRejectedValue({ statusCode: 403 })
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
    expect(res.isError).toBe(true)
    const text = (res.content as any[])[0].text as string
    expect(text).toContain('read-only for you')
    expect(text).toContain('tool_api__get_page')
    expect(text).not.toContain('403')
  })

  it('getPageForEditing rejects an empty path before hitting the read layer', async () => {
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: '' } })
    expect(res.isError).toBe(true)
    expect(getKbPage).not.toHaveBeenCalled()
  })

  it('degrades the read output schema to an open object when the schema fetch fails', async () => {
    fetchFrontmatterSchema.mockRejectedValue(new Error('down'))
    const { client } = await connect()
    const tool = (await client.listTools()).tools.find(t => t.name === 'getPageForEditing')!
    const frontmatter = (tool.outputSchema as Record<string, any>).properties.frontmatter
    expect(frontmatter).toEqual({ type: 'object' })
  })
  it('serves the page markdown as the read path projected it', async () => {
    // The entity boundary is the read path's, not this tool's (ADR 0014) —
    // kb-read.test.ts pins it. Here: the text block and the structured field
    // carry the same bytes.
    getKbPage.mockResolvedValue({ ...PAGE, markdown: '---\nsummary: null\n---\n\nWiki & AI {#b-1}' })
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    const markdown = (res.structuredContent as any).markdown as string
    expect(markdown).toContain('Wiki & AI {#b-1}')
    expect((res.content as any[])[0].text).toBe(markdown)
  })

  it('names who is in the page and the block each is in', async () => {
    getKbPage.mockResolvedValue(PAGE)
    live.doc = docWithEditor()
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect((res.structuredContent as any).people)
      .toEqual([{ who: { uid: 4, name: 'editor1', via: null }, block: 'b-1', clientId: 41 }])
    expect((res.content as any[])[0].text).toBe(PAGE.markdown)
  })

  it('answers an empty snapshot for a page nobody has open', async () => {
    getKbPage.mockResolvedValue(PAGE)
    const { client } = await connect()
    const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })

    expect((res.structuredContent as any).people).toEqual([])
    expect((res.content as any[])[0].text).toBe(PAGE.markdown)
    expect(joinAgentSession).not.toHaveBeenCalled()
  })

  it.each([
    ['somebody is in the page', docWithEditor],
    ['nobody has the page open', () => null],
  ])('names nobody to a caller that may not watch the session, when %s', async (_, liveDoc) => {
    getKbPage.mockResolvedValue(PAGE)
    live.doc = liveDoc()
    const scopes = live.gate.fetchIdentity
    live.gate.fetchIdentity = async () => ({ uid: 7, name: 'fago', via: 'Claude', agent: null, scopes: ['agent_read'] })
    try {
      const { client } = await connect()
      const res = await client.callTool({ name: 'getPageForEditing', arguments: { path: 'intro' } })
      expect(res.structuredContent).not.toHaveProperty('people')
      expect((res.content as any[])[0].text).toBe(PAGE.markdown)
    }
    finally {
      live.gate.fetchIdentity = scopes
    }
  })
})
