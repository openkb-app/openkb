import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as Y from 'yjs'
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap'
import { editorSchema } from '#shared/editor/schema'

vi.mock('./drupal', () => ({
  fetchCeWorkingCopy: vi.fn(),
  commitKbPageWithAuth: vi.fn(),
}))
import { fetchCeWorkingCopy, commitKbPageWithAuth } from './drupal'
import { CommitValidationError, serializeYDoc } from './commit'
import { resetDocumentToBody, seedFromDrupal } from './doc-seed'
import { commit } from '../test-support/commit'

const readMock = vi.mocked(fetchCeWorkingCopy)
const commitMock = vi.mocked(commitKbPageWithAuth)
const ARG = { trigger: 'quiet' as const, identity: { token: 'collab' } }

/** A document holding one paragraph. */
function docWith(text: string): Y.Doc {
  return prosemirrorJSONToYDoc(editorSchema, {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  } as never, 'default')
}

/** Appends a paragraph to the document's body. */
function appendParagraph(ydoc: Y.Doc, text: string): void {
  const paragraph = new Y.XmlElement('paragraph')
  paragraph.insert(0, [new Y.XmlText(text)])
  const fragment = ydoc.getXmlFragment('default')
  fragment.insert(fragment.length, [paragraph])
}

/** The host holding one document. */
function host(ydoc: Y.Doc) {
  return { documents: new Map<string, unknown>([['node:1', ydoc]]) } as never
}

/** A stored revision as Drupal answers a write or a read. */
function revision(title: string, body: string, changed: number) {
  return { titleHeading: `# ${title} {#b-00000001}\n\n`, title, body, changed, blockMeta: '{"v":1,"blocks":{}}' }
}

describe('cached write base: a revert in the second of the last checkpoint', () => {
  beforeEach(() => {
    readMock.mockReset()
    commitMock.mockReset()
  })

  it('writes the next checkpoint with the reverted title', async () => {
    const ydoc = docWith('draft text')
    readMock.mockResolvedValueOnce({ page: { ...revision('Draft title', 'old', 90), id: 'u', nid: 1 } } as never)
    const draft = revision('Draft title', await serializeYDoc(ydoc), 100)
    commitMock.mockResolvedValueOnce({ changed: 100, review: null, files: {}, stored: draft })
    expect((await commit(host(ydoc), 'node:1', ARG)).outcome).toBe('committed')

    // The revert route writes the published revision in the same second and
    // re-seeds the document onto it.
    const published = revision('Published title', 'published text\n', 100)
    await resetDocumentToBody(ydoc, 'published text\n', 100)
    readMock.mockResolvedValue({ page: { ...published, id: 'u', nid: 1 } } as never)

    appendParagraph(ydoc, 'edit after revert')
    commitMock.mockResolvedValueOnce({ changed: 101, review: null, files: {}, stored: draft })
    const res = await commit(host(ydoc), 'node:1', ARG)

    expect(res.outcome).toBe('committed')
    // Drupal's token check passes: the same second is the same token.
    expect(commitMock.mock.calls[1]![3]!.basedOnChanged).toBe(100)
    // The heading must spell the title Drupal holds now.
    expect(commitMock.mock.calls[1]![2]).toMatch(/^# Published title /)
  })

  it('writes the next checkpoint with the title an idle reseed took in', async () => {
    const ydoc = docWith('our text')
    readMock.mockResolvedValueOnce({ page: { ...revision('Ours', 'old', 90), id: 'u', nid: 1 } } as never)
    const ours = revision('Ours', await serializeYDoc(ydoc), 100)
    commitMock.mockResolvedValueOnce({ changed: 100, review: null, files: {}, stored: ours })
    await commit(host(ydoc), 'node:1', ARG)

    // Another writer renamed the page and rewrote its body in the same second;
    // the idle reseed resets the document onto it.
    const theirs = revision('Theirs', 'their text\n', 100)
    readMock.mockResolvedValue({ page: { ...theirs, id: 'u', nid: 1 } } as never)
    const outcome = await seedFromDrupal('node:1', ydoc, {
      fetchChanged: async () => 100,
      fetchBody: async () => theirs.body,
    }, 'idle')
    expect(outcome).toBe('reset')

    appendParagraph(ydoc, 'edit after reseed')
    commitMock.mockResolvedValueOnce({ changed: 101, review: null, files: {}, stored: theirs })
    await commit(host(ydoc), 'node:1', ARG)

    expect(commitMock.mock.calls[1]![3]!.basedOnChanged).toBe(100)
    expect(commitMock.mock.calls[1]![2]).toMatch(/^# Theirs /)
  })
})

describe('payload extenders: an extender throwing on a document caught mid-flight', () => {
  beforeEach(() => {
    readMock.mockReset()
    commitMock.mockReset()
  })

  /** A document whose body has not been seeded, while Drupal holds a page. */
  function midFlight(): Y.Doc {
    const ydoc = new Y.Doc()
    ydoc.getXmlFragment('default')
    ydoc.getMap('_meta').set('drupal_changed', 100)
    ydoc.getMap('_meta').set('last_commit_hash', 'hash-of-the-stored-body')
    readMock.mockResolvedValue({ page: { ...revision('Page', 'stored text\n', 100), id: 'u', nid: 1 } } as never)
    return ydoc
  }

  it('skips quietly on a validation error', async () => {
    const ydoc = midFlight()
    const res = await commit(host(ydoc), 'node:1', {
      ...ARG,
      hooks: { payloadExtenders: [() => { throw new CommitValidationError('Validation failed', { field_kb_tags: ['gone'] }) }] },
    })

    expect(commitMock).not.toHaveBeenCalled()
    expect(res.outcome).toBe('empty-body')
    expect(ydoc.getMap('_meta').get('commit_error')).toBeUndefined()
  })

  it('skips quietly on any other error', async () => {
    const ydoc = midFlight()
    const res = await commit(host(ydoc), 'node:1', {
      ...ARG,
      hooks: { payloadExtenders: [() => { throw Object.assign(new Error('Forbidden'), { statusCode: 403 }) }] },
    })

    expect(commitMock).not.toHaveBeenCalled()
    expect(res.outcome).toBe('empty-body')
  })
})
