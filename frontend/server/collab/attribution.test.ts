import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { Hocuspocus } from '@hocuspocus/server'
import { CollabAttribution } from './attribution'
import { sessionWindow } from '../utils/collab-attribution'
import { addPageFile, fileNameMap, setFileHidden } from '#shared/utils/page-files'

const AGENT = { agent: true, seat: { uid: 5, agent: 'client-1', via: 'Claude', name: 'ada' } }

/** A document attached to a fresh attribution, with its ledger. */
function attached() {
  const attribution = new CollabAttribution({ documents: new Map() } as unknown as Hocuspocus, 'test-key')
  const doc = new Y.Doc()
  attribution.attach('node:1', doc, '')
  return { doc, ledger: attribution.ledgerFor('node:1') }
}

describe('page file writers', () => {
  it('books the writer of a file list under its field key', () => {
    const { doc, ledger } = attached()
    doc.transact(() => addPageFile(doc, 'attachments', 'f-1'), AGENT)

    expect([...ledger.fieldWriters.keys()]).toEqual(['attachments'])
    expect(sessionWindow(ledger, ['attachments']).blocks['field:attachments'])
      .toEqual([{ uid: 5, agent: 'client-1' }])
  })

  it('books a hidden flag to the attachments holding the file', () => {
    const { doc, ledger } = attached()
    doc.transact(() => addPageFile(doc, 'attachments', 'f-1'))
    doc.transact(() => addPageFile(doc, 'images', 'f-2'))
    doc.transact(() => setFileHidden(doc, 'f-2', true), AGENT)
    expect(ledger.fieldWriters.size).toBe(0)

    doc.transact(() => setFileHidden(doc, 'f-1', true), AGENT)
    expect([...ledger.fieldWriters.keys()]).toEqual(['attachments'])
  })

  it('books a name to the list holding the file', () => {
    const { doc, ledger } = attached()
    doc.transact(() => addPageFile(doc, 'images', 'f-2'))
    doc.transact(() => fileNameMap(doc).set('f-2', 'Diagram'), AGENT)

    expect([...ledger.fieldWriters.keys()]).toEqual(['images'])
  })

  it('books nobody for a write without a writer', () => {
    const { doc, ledger } = attached()
    doc.transact(() => addPageFile(doc, 'attachments', 'f-1'))

    expect(ledger.fieldWriters.size).toBe(0)
  })
})
