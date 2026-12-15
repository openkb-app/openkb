import { describe, it, expect, vi, beforeEach } from 'vitest'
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
  findKbPageByPath,
  routeAgentEdit,
} from '../mcp-server.test-harness'
import { AgentJoinError, AgentOpsError } from '../session-router'
import { UnlistedFileError } from '../agent-peer'

/**
 * updateFields, driven through a real MCP client. The session router is mocked
 * — it is covered by session-router.test.ts — but its error classes are real,
 * which is what exercises the tool's refusal mapping for what it is.
 */

vi.mock('../kb-read', () => kbReadMock)
vi.mock('../drupal', () => drupalMock)
vi.mock('../session-router', importOriginal => sessionRouterMock(importOriginal))
vi.mock('../hocuspocus', () => hocuspocusMock)
vi.mock('../page-export', () => pageExportMock)
vi.mock('../drupal-tools', () => drupalToolsMock)
vi.mock('../tool-manifest', () => toolManifestMock)

/** The text of a tool result's first content item. */
function firstText(result: object): string {
  const [first] = (result as { content: Array<{ text?: string }> }).content
  return first?.text ?? ''
}

describe('updateFields', () => {
  beforeEach(resetMocks)

  it("updateFields' input schema is the exposure contract itself", async () => {
    const { client } = await connect()
    const updateFields = (await client.listTools()).tools.find(t => t.name === 'updateFields')!
    const fields = (updateFields.inputSchema as Record<string, any>).properties.fields
    // Writable keys track the form display — no field list in the tool.
    expect(Object.keys(fields.properties).sort()).toEqual(['description', 'owner', 'title'])
  })

  it('updateFields takes a reference by its label', async () => {
    const { client } = await connect()
    const updateFields = (await client.listTools()).tools.find(t => t.name === 'updateFields')!
    const owner = (updateFields.inputSchema as Record<string, any>).properties.fields.properties.owner
    expect(owner.anyOf.map((option: { type: string }) => option.type)).toEqual(['object', 'string'])
  })

  it('updateFields takes an exported frontmatter block and names the read-only keys it skipped', async () => {
    const { client } = await connect()
    const res = await client.callTool({
      name: 'updateFields',
      arguments: {
        path: 'intro',
        fields: {
          'title': 'Intro',
          'description': 'A new description.',
          'status': 'draft',
          'generated': { by: 'human:1', at: '2026-12-13T10:00:00Z' },
          'x-openkb-owner': 'marta',
          'x-openkb-origin': 'https://kb.example.com',
        },
      },
    })

    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(),
      { fields: { title: 'Intro', description: 'A new description.', owner: 'marta' } },
    )
    expect(res.structuredContent).toMatchObject({ ok: true, warnings: ['Skipped read-only keys: status, generated, x-openkb-origin.'] })
    expect(firstText(res)).toContain('Skipped read-only keys: status, generated, x-openkb-origin.')
  })

  it('updateFields keeps the shapes Drupal accepts and drops the widget rendering details', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    const fields = (tools.find(t => t.name === 'updateFields')!.inputSchema as Record<string, any>)
      .properties.fields

    // Form concerns — rows, placeholders, autocomplete match limits — stay
    // server-side; nothing an agent writes with is lost.
    expect(JSON.stringify(fields)).not.toContain('x-widget')
    expect(fields.properties.description).toEqual({ type: 'string', 'x-field-name': 'field_kb_description' })
    expect(fields.required).toEqual(['description'])

    // And the same schema feeds the read tool's projection, so neither payload
    // carries the hints.
    const frontmatter = (tools.find(t => t.name === 'getPageForEditing')!.outputSchema as Record<string, any>)
      .properties.frontmatter
    expect(JSON.stringify(frontmatter)).not.toContain('x-widget')
  })

  it('updateFields routes the values through the session and reports what it did', async () => {
    const { client } = await connect()
    const res = await client.callTool({
      name: 'updateFields',
      arguments: { path: 'intro', fields: { description: 'A new description.' } },
    })

    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' }, { fields: { description: 'A new description.' } },
    )
    expect(res.structuredContent).toEqual({
      ok: true,
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: ['description'], blocks: {} },
    })
  })

  it('updateFields routes file adds and removes, and refuses a bare list', async () => {
    const A = '11111111-2222-4333-8444-555555555555'
    const { client } = await connect()
    const files = { attachments: { remove: [A] }, images: { add: [A] } }
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files } })
    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' }, { fields: {}, files },
    )

    routeAgentEdit.mockClear()
    const bare = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { attachments: [A] } } })
    expect(bare.isError).toBe(true)
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('updateFields routes file names, and refuses a name keyed by something not a file UUID', async () => {
    const A = '11111111-2222-4333-8444-555555555555'
    const { client } = await connect()
    const files = { attachments: { names: { [A]: 'Annual report' } } }
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files } })
    expect(res.isError).toBeFalsy()
    expect(routeAgentEdit).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), { nid: 7, name: expect.any(String), path: 'intro' }, { fields: {}, files },
    )

    routeAgentEdit.mockClear()
    const bad = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { attachments: { names: { 'report.pdf': 'Annual report' } } } } })
    expect(bad.isError).toBe(true)
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('updateFields refuses a name longer than 255 characters, counting an emoji as one', async () => {
    const A = '11111111-2222-4333-8444-555555555555'
    const { client } = await connect()
    const fits = { attachments: { names: { [A]: `${'a'.repeat(254)}😀` } } }
    expect((await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: fits } })).isError).toBeFalsy()

    routeAgentEdit.mockClear()
    const long = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { attachments: { names: { [A]: 'a'.repeat(256) } } } } })
    expect(long.isError).toBe(true)
    expect(long.structuredContent).toMatchObject({ ok: false, errors: { attachments: [expect.stringContaining('255')] } })
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('updateFields refuses more than 50 added files per list', async () => {
    const uuids = Array.from({ length: 51 }, (_, index) => `11111111-2222-4333-8444-${String(index).padStart(12, '0')}`)
    const { client } = await connect()
    const many = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { attachments: { add: uuids } } } })

    expect(many.isError).toBe(true)
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })

  it('updateFields names a file it did not add, with the way forward, and reports the rest', async () => {
    const OWN = '11111111-2222-4333-8444-555555555555'
    const FOREIGN = '11111111-2222-4333-8444-666666666666'
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: ['attachments'], blocks: {}, written: {}, unchanged: [], removed: [], notAccepted: [{ list: 'attachments', file: FOREIGN }] },
    })
    const { client } = await connect()
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { attachments: { add: [OWN, FOREIGN] } } } })

    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({
      ok: true,
      applied: { fields: ['attachments'] },
      notAccepted: [{ list: 'attachments', file: FOREIGN }],
    })
    const text = firstText(res)
    expect(text).toContain(`Not accepted: ${FOREIGN} (attachments)`)
    expect(text).toContain('Only files you uploaded yourself may be added')
    expect(text).toContain('tool_api__file_upload_url')
    expect(text).toContain('tool_api__upload_attachment')
  })

  it('updateFields answers a call that only adds files it may not add as a state, not an error', async () => {
    const FOREIGN = '11111111-2222-4333-8444-666666666666'
    routeAgentEdit.mockResolvedValue({
      nid: 7,
      entry: 'started',
      observers: 0,
      people: [],
      applied: { fields: [], blocks: {}, written: {}, unchanged: [], removed: [], notAccepted: [{ list: 'images', file: FOREIGN }] },
    })
    const { client } = await connect()
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { images: { add: [FOREIGN] } } } })

    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toMatchObject({ ok: false, nid: 7, notAccepted: [{ list: 'images', file: FOREIGN }] })
    expect(firstText(res)).toContain(`Not accepted: ${FOREIGN} (images)`)
  })

  it('updateFields refuses a name for a file not on the list', async () => {
    const A = '11111111-2222-4333-8444-555555555555'
    routeAgentEdit.mockRejectedValue(new UnlistedFileError('images', A))
    const { client } = await connect()
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', files: { images: { names: { [A]: 'Chart' } } } } })
    expect(res.isError).toBe(true)
    expect(firstText(res)).toContain(`File "${A}" is not on the page's images`)
  })

  it('an unknown field key is answered per field, not refused as an undeclared argument', async () => {
    routeAgentEdit.mockRejectedValue(new AgentOpsError({ not_a_field: ['Unknown field.'] }))
    const { client } = await connect()
    const res = await client.callTool({
      name: 'updateFields',
      arguments: { path: 'intro', fields: { not_a_field: 'x' } },
    })

    // The field set is the site's, so the argument check must not close it:
    // the write answers, and the agent gets the structured message.
    expect(res.structuredContent).toMatchObject({ ok: false, errors: { not_a_field: ['Unknown field.'] } })
    expect(routeAgentEdit).toHaveBeenCalled()
  })

  it('a rejected value comes back as a structured per-field refusal', async () => {
    routeAgentEdit.mockRejectedValue(new AgentOpsError({ description: ['Too long.'] }))
    const { client } = await connect()
    const res = await client.callTool({
      name: 'updateFields',
      arguments: { path: 'intro', fields: { description: 'x'.repeat(500) } },
    })

    expect(res.isError).toBe(true)
    // Structured, not prose: the agent can act on the per-field messages, and
    // the client validates them against the tool's declared output schema.
    expect(res.structuredContent).toMatchObject({ ok: false, errors: { description: ['Too long.'] } })
    expect(firstText(res)).toContain('nothing was written')
  })

  it('a refused join is a tool result, not a transport failure', async () => {
    routeAgentEdit.mockRejectedValue(new AgentJoinError('scope', 'The "agent_write" scope is required to edit.'))
    const { client } = await connect()
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'intro', fields: {} } })

    expect(res.isError).toBe(true)
    expect((res.structuredContent as any).ok).toBe(false)
    expect(firstText(res)).toContain('agent_write')
  })

  it('an unknown path is refused without touching the router', async () => {
    findKbPageByPath.mockResolvedValue(null)
    const { client } = await connect()
    const res = await client.callTool({ name: 'updateFields', arguments: { path: 'nope', fields: {} } })

    expect(res.isError).toBe(true)
    expect(firstText(res)).toContain('Page not found')
    expect(routeAgentEdit).not.toHaveBeenCalled()
  })
})
