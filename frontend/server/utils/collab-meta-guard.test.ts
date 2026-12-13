import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { restoreServerMapAfterPeerWrites, SERVER_MAPS } from './collab-meta-guard'

/** The origin hocuspocus tags a socket peer's update with. */
const SOCKET_PEER = { source: 'connection', connection: { socketId: 'socket-1', context: { user: { uid: 7 } } } }

const BASELINE = { title: 'Old', description: 'Old text' }

const SNAPSHOT = '{"fieldWriters":{"description":["agent"]}}'

/** A server document with a seeded baseline, and a peer synced to it. */
function serverAndPeer(): { server: Y.Doc, peer: Y.Doc } {
  const server = new Y.Doc()
  for (const mapName of SERVER_MAPS) {
    restoreServerMapAfterPeerWrites(server, mapName)
  }
  server.transact(() => {
    server.getMap('_meta').set('fields_baseline', BASELINE)
    server.getMap('_attribution').set('snapshot', SNAPSHOT)
    server.getMap('_attribution').set('signature', 'sig-now')
    server.getMap('fields').set('title', 'Old')
    server.getMap('fields').set('description', 'Old text')
  })
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(server))
  return { server, peer }
}

/** Applies one change of the peer to the server, as its socket delivers it. */
function deliverPeerChange(server: Y.Doc, peer: Y.Doc, change: (peer: Y.Doc) => void): void {
  change(peer)
  Y.applyUpdate(server, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(server)), SOCKET_PEER)
}

describe('restoreServerMapAfterPeerWrites', () => {
  it('keeps a peer\'s frontmatter change', () => {
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, doc => doc.getMap('fields').set('description', 'New text'))
    expect(server.getMap('fields').get('description')).toBe('New text')
    expect(server.getMap('_meta').get('fields_baseline')).toEqual(BASELINE)
  })

  it('sets the fields baseline back after a peer rewrote it', () => {
    // Else the field reads as unchanged and its writers are dropped.
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, (doc) => {
      doc.getMap('fields').set('description', 'New text')
      doc.getMap('_meta').set('fields_baseline', { title: 'Old', description: 'New text' })
    })
    expect(server.getMap('fields').get('description')).toBe('New text')
    expect(server.getMap('_meta').get('fields_baseline')).toEqual(BASELINE)
  })

  it('removes a key a peer added', () => {
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, doc => doc.getMap('_meta').set('review', { at: 1 }))
    expect(server.getMap('_meta').has('review')).toBe(false)
  })

  it('restores a key a peer deleted', () => {
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, doc => doc.getMap('_meta').delete('fields_baseline'))
    expect(server.getMap('_meta').get('fields_baseline')).toEqual(BASELINE)
  })

  it('reaches the peer too', () => {
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, doc => doc.getMap('_meta').set('fields_baseline', {}))
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(server, Y.encodeStateVector(peer)))
    expect(peer.getMap('_meta').get('fields_baseline')).toEqual(BASELINE)
  })

  it('leaves this server\'s own writes alone', () => {
    const { server } = serverAndPeer()
    server.getMap('_meta').set('fields_baseline', { title: 'New' })
    expect(server.getMap('_meta').get('fields_baseline')).toEqual({ title: 'New' })
  })

  it('sets the attribution snapshot back after a peer replayed an older one', () => {
    // Else a reload adopts the older snapshot and loses the field writers.
    const { server, peer } = serverAndPeer()
    deliverPeerChange(server, peer, (doc) => {
      doc.getMap('_attribution').set('snapshot', '{"fieldWriters":{}}')
      doc.getMap('_attribution').set('signature', 'sig-older')
    })
    expect(server.getMap('_attribution').get('snapshot')).toBe(SNAPSHOT)
    expect(server.getMap('_attribution').get('signature')).toBe('sig-now')
  })
})
