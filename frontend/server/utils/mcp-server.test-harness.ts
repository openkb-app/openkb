import { vi } from 'vitest'
import type { H3Event } from 'h3'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { StaleBlockError } from './agent-peer'
import { routeAgentEditRunningContentCheck } from './session-router.test-harness'

/**
 * The rig the MCP suites share: the mocked layers a tool call runs over, and a
 * real MCP client connected to the server over an in-memory transport — the
 * same tools/list + tools/call path the HTTP endpoint serves.
 *
 * It lives beside mcp-server.ts rather than under mcp-tools/, so no MCP type
 * reaches that directory, in test code either.
 *
 * A suite declares the mocks it needs with the exported factories, e.g.
 * `vi.mock('./kb-read', () => kbReadMock)`. Those factories run when the
 * mocked module is first imported, so this file reaches every mocked module
 * through `await import(...)` and a suite imports this file before any of
 * them — otherwise the factory would close over a binding not yet
 * initialised.
 */

export const getKbPage = vi.fn()
export const fetchFrontmatterSchema = vi.fn()
export const findKbPageByPath = vi.fn()
export const fetchCeNode = vi.fn()
export const fetchCePage = vi.fn()
export const fetchCePageFollowingRedirects = vi.fn()
/** The spaces the caller may read, by UUID; none unless a case says otherwise. */
export const readableSpaces = vi.fn()
export const fetchFrontmatterSpecs = vi.fn()
export const listDrupalTools = vi.fn()
export const callDrupalTool = vi.fn()
export const toolManifest = vi.fn()

/**
 * The write tools route through the session router; the router itself is
 * covered by session-router.test.ts. Keeping the error classes real is what
 * lets the tools' `instanceof` mapping be exercised for what it is.
 */
export const routeAgentEdit = vi.fn()

/** The session a watching tool joins; the router's own gate is tested there. */
export const joinAgentSession = vi.fn()

export const kbReadMock = { getKbPage: (...a: unknown[]) => getKbPage(...a) }
export const drupalMock = {
  fetchFrontmatterSchema: (...a: unknown[]) => fetchFrontmatterSchema(...a),
  findKbPageByPath: (...a: unknown[]) => findKbPageByPath(...a),
  fetchCeNode: (...a: unknown[]) => fetchCeNode(...a),
  fetchCePage: (...a: unknown[]) => fetchCePage(...a),
  fetchCePageFollowingRedirects: (...a: unknown[]) => fetchCePageFollowingRedirects(...a),
  fetchFrontmatterSpecs: (...a: unknown[]) => fetchFrontmatterSpecs(...a),
  bearerAuthHeaders: (token: string) => ({ Authorization: `Bearer ${token}` }),
}
/** The session gate admits the caller, so a read asks who is in the page. */
export const hocuspocusMock = {
  useAgentRouter: () => ({
    fetchIdentity: async () => ({ uid: 7, name: 'fago', via: 'Claude', agent: null, scopes: ['agent_write'] }),
    checkNodeAccess: async () => ({ allowed: true, denied: [] as string[] }),
  }),
}
/** The page exports run Nitro's runtime, which these suites do not boot. */
export const pageExportMock = {
  exportPageMarkdown: vi.fn(),
  // Every reference known, no space readable: a write answers no warnings.
  pageReferenceResolvers: () => ({
    pages: async (nids: number[]) => Object.fromEntries(nids.map(nid => [nid, { title: '', path: '' }])),
    users: async (uids: number[]) => Object.fromEntries(uids.map(uid => [uid, ''])),
    files: async (uuids: string[]) => Object.fromEntries(uuids.map(uuid => [uuid, {}])),
  }),
  readableSpaces: (...a: unknown[]) => readableSpaces(...a),
}

/**
 * The Drupal tools are relayed over MCP (drupal-tools.ts, covered there);
 * mocked so the wiring can be asserted with tools these suites have never
 * heard of, which is the property the relay exists for.
 */
export const drupalToolsMock = {
  listDrupalTools: (...a: unknown[]) => listDrupalTools(...a),
  callDrupalTool: (...a: unknown[]) => callDrupalTool(...a),
}

/**
 * Drupal's tool manifest (tool-manifest.ts, covered there); every session tool
 * is enabled unless a case says otherwise.
 */
export const toolManifestMock = {
  toolManifest: (...a: unknown[]) => toolManifest(...a),
}

/** The instructions Drupal's tool manifest serves in these suites. */
export const INSTRUCTIONS = 'Instructions, as Drupal serves them.'

/** A tool manifest enabling `names`, each described as Drupal would. */
export function manifestOf(names: string[]) {
  return {
    instructions: INSTRUCTIONS,
    tools: new Map(names.map(name => [name, {
      description: `Drupal describes ${name}.`,
      inputSchema: { properties: { path: { description: `Drupal describes ${name}'s path.` } } },
    }])),
  }
}

/** Every session tool, by the name Drupal's tool manifest lists it under. */
export const SESSION_TOOLS = [
  'comment_on_block',
  'get_page_export',
  'get_page_for_editing',
  'place_caret',
  'update_blocks',
  'update_fields',
  'wait_for_changes',
]

export async function sessionRouterMock(
  importOriginal: <T>() => Promise<T>,
): Promise<Record<string, unknown>> {
  const actual = await importOriginal<typeof import('./session-router')>()
  return {
    ...actual,
    routeAgentEdit: routeAgentEditRunningContentCheck(routeAgentEdit),
    joinAgentSession: (...a: unknown[]) => joinAgentSession(...a),
  }
}

export const EVENT = {
  path: '/mcp',
  context: {},
  node: {
    req: { url: '/mcp', headers: { host: 'kb.example.test', authorization: 'Bearer agent-token' } },
    // waitForChanges gives up its wait when the client goes away.
    res: { on: () => {} },
  },
} as unknown as H3Event

export const SPECS = [
  { key: 'description', name: 'field_kb_description', multiple: false, reference: false },
  { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true, entityType: 'user', bundles: [] },
]

export const APPLIED = {
  nid: 7,
  entry: 'started',
  observers: 0,
  people: [],
  applied: { fields: ['description'], blocks: {}, written: {}, unchanged: [], removed: [] },
}

export const SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: {
    description: {
      type: 'string',
      'x-field-name': 'field_kb_description',
      'x-widget': { type: 'string_textarea', settings: { rows: 3, placeholder: 'One-paragraph abstract.' } },
    },
    owner: {
      type: 'object',
      'x-entity-reference': { entity_type: 'user' },
      'x-field-name': 'field_kb_owner',
      'x-widget': { type: 'entity_reference_autocomplete', settings: { match_limit: 10, size: 60 } },
    },
  },
  required: ['description'],
  additionalProperties: false,
}

/** A page as the read layer projects it — one body, in the markdown. */
export const PAGE = {
  nid: 7,
  path: 'intro',
  title: 'Intro',
  frontmatter: { description: 'An abstract.', owner: null },
  markdown: '---\nsummary: An abstract.\nowner: null\n---\n\n# Intro {#b-1}',
  versions: { 'b-1': '05b561c1ae22' },
}

export const STALE = 'c070666432ee'

/** A refusal the real CAS check produced, not a hand-written stand-in. */
export async function refusalFromTheCasCheck(): Promise<StaleBlockError> {
  const { refuseStaleBlocks } = await import('./agent-peer')
  const { blockSegments } = await import('./block-versions')
  try {
    refuseStaleBlocks(blockSegments('first {#b-1}'), [{ id: 'b-1', expect: STALE, markdown: 'agent rewrite' }])
  }
  catch (err) {
    return err as StaleBlockError
  }
  throw new Error('the CAS check accepted a stale version')
}

/** The state every suite starts a case from. */
export function resetMocks(): void {
  getKbPage.mockReset()
  fetchFrontmatterSchema.mockReset().mockResolvedValue(SCHEMA)
  findKbPageByPath.mockReset().mockResolvedValue({ id: 'n-1', nid: 7, path: 'intro' })
  fetchCeNode.mockReset()
  fetchCePage.mockReset().mockResolvedValue(null)
  fetchCePageFollowingRedirects.mockReset().mockResolvedValue(null)
  readableSpaces.mockReset().mockResolvedValue(new Map<string, string>())
  fetchFrontmatterSpecs.mockReset().mockResolvedValue(SPECS)
  routeAgentEdit.mockReset().mockResolvedValue(APPLIED)
  joinAgentSession.mockReset()
  listDrupalTools.mockReset().mockResolvedValue([])
  callDrupalTool.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'relayed' }] })
  toolManifest.mockReset().mockResolvedValue(manifestOf(SESSION_TOOLS))
}

/** A client and the server it drives, over the in-memory transport. */
export async function connect() {
  const { createMcpServer } = await import('./mcp-server')
  const server = await createMcpServer(EVENT)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(clientTransport)
  return { client, server }
}
