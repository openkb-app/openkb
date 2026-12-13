import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as Y from 'yjs'
import { initProseMirrorDoc, prosemirrorJSONToYDoc, relativePositionToAbsolutePosition } from '@tiptap/y-tiptap'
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
  joinAgentSession,
} from '../mcp-server.test-harness'
import { editorSchema } from '#shared/editor/schema'
import type { PeerCursor } from '#shared/utils/presence'

/**
 * placeCaret, driven through a real MCP client over a real document.
 *
 * The session is stood in for; the caret it is handed is resolved against the
 * genuine Y.Doc underneath. How long the caret stays is agent-peer.ts's.
 */

vi.mock('../kb-read', () => kbReadMock)
vi.mock('../drupal', () => drupalMock)
vi.mock('../session-router', importOriginal => sessionRouterMock(importOriginal))
vi.mock('../hocuspocus', () => hocuspocusMock)
vi.mock('../page-export', () => pageExportMock)
vi.mock('../drupal-tools', () => drupalToolsMock)
vi.mock('../tool-manifest', () => toolManifestMock)

/** A session over two blocks, the second with a mark inside its text. */
function session() {
  const doc = prosemirrorJSONToYDoc(editorSchema, {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { id: 'b-1' }, content: [{ type: 'text', text: 'first' }] },
      {
        type: 'paragraph',
        attrs: { id: 'b-2' },
        content: [
          { type: 'text', text: 'The tower is ' },
          { type: 'text', text: '324 m', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' tall, 324 m.' },
        ],
      },
    ],
  }, 'default')
  const placeCaret = vi.fn()
  const release = vi.fn()
  joinAgentSession.mockResolvedValue({
    session: { doc, placeCaret },
    keepAlive: () => release,
    remainingMs: 60_000,
  })
  return { doc, placeCaret, release }
}

/** The text a cursor spans, and the text before its head in its block. */
function spanned(doc: Y.Doc, cursor: PeerCursor): { selected: string, beforeHead: string } {
  const fragment = doc.getXmlFragment('default')
  const { doc: pm, mapping } = initProseMirrorDoc(fragment, editorSchema)
  const at = (json: unknown) => relativePositionToAbsolutePosition(doc, fragment, Y.createRelativePositionFromJSON(json), mapping)!
  const anchor = at(cursor.anchor)
  const head = at(cursor.head)
  const $head = pm.resolve(head)
  return {
    selected: pm.textBetween(anchor, head),
    beforeHead: pm.textBetween($head.start(), head),
  }
}

describe('placeCaret', () => {
  beforeEach(resetMocks)

  it('places a caret at the end of a block', async () => {
    const { doc, placeCaret, release } = session()
    const { client } = await connect()

    const res = await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-1' } })

    expect(res.isError).toBeFalsy()
    expect(res.structuredContent).toEqual({ ok: true, nid: 7, block: 'b-1' })
    expect(spanned(doc, placeCaret.mock.calls[0]![0])).toEqual({ selected: '', beforeHead: 'first' })
    expect(release).toHaveBeenCalledOnce()
  })

  it('selects a quote, across marks, with the caret at its end', async () => {
    const { doc, placeCaret } = session()
    const { client } = await connect()

    const res = await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-2', quote: 'is 324 m tall' } })

    expect(res.structuredContent).toEqual({ ok: true, nid: 7, block: 'b-2', quote: 'is 324 m tall' })
    expect(spanned(doc, placeCaret.mock.calls[0]![0])).toEqual({ selected: 'is 324 m tall', beforeHead: 'The tower is 324 m tall' })
  })

  it('selects the occurrence asked for', async () => {
    const { doc, placeCaret } = session()
    const { client } = await connect()

    await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-2', quote: '324 m', occurrence: 2 } })

    expect(spanned(doc, placeCaret.mock.calls[0]![0]).beforeHead).toBe('The tower is 324 m tall, 324 m')
  })

  it('refuses a quote the block does not hold, naming the block, and places nothing', async () => {
    const { placeCaret } = session()
    const { client } = await connect()

    const res = await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-2', quote: 'Eiffel' } })

    expect(res.isError).toBe(true)
    expect((res.structuredContent as any).message).toMatch(/Block "b-2" does not contain the quote/)
    expect(placeCaret).not.toHaveBeenCalled()
  })

  it('refuses a block the page does not hold, and places nothing', async () => {
    const { placeCaret } = session()
    const { client } = await connect()

    const res = await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-9' } })

    expect(res.isError).toBe(true)
    expect((res.structuredContent as any).message).toBe('No block "b-9" in this page.')
    expect(placeCaret).not.toHaveBeenCalled()
  })

  it('refuses an occurrence without a quote before joining', async () => {
    session()
    const { client } = await connect()

    const res = await client.callTool({ name: 'placeCaret', arguments: { path: 'intro', block: 'b-1', occurrence: 2 } })

    expect(res.isError).toBe(true)
    expect(joinAgentSession).not.toHaveBeenCalled()
  })
})
