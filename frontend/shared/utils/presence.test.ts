import { describe, expect, it } from 'vitest'
import {
  FALLBACK_COLOR,
  collabColor,
  initialsOf,
  luminanceOf,
  peerLabel,
  peerProfilePath,
  presenceFromStates,
  profileAvatarPicture,
  readableInkOn,
  samePresence,
} from './presence'

describe('initialsOf', () => {
  it('takes the first letters of the first two words', () => {
    expect(initialsOf('Wolfgang Ziegler')).toBe('WZ')
    expect(initialsOf('admin')).toBe('A')
    expect(initialsOf('Anna Maria Muster')).toBe('AM')
  })

  it('skips punctuation-only words and survives empty input', () => {
    expect(initialsOf('- fago')).toBe('F')
    expect(initialsOf('')).toBe('?')
    expect(initialsOf('   ')).toBe('?')
  })
})

describe('collabColor', () => {
  it('is stable per uid and distinct for adjacent uids', () => {
    expect(collabColor(1)).toBe(collabColor(1))
    expect(collabColor(1)).not.toBe(collabColor(2))
  })

  it('is a 6-digit hex colour, the only notation the collaboration caret accepts', () => {
    for (let uid = 0; uid < 1000; uid++) expect(collabColor(uid)).toMatch(/^#[0-9a-f]{6}$/)
    // uid 0 → hue 0: hsl(0 65% 45%).
    expect(collabColor(0)).toBe('#bd2828')
  })
})

describe('readableInkOn', () => {
  // Reuses luminanceOf; the four absolute values below are the check on it.
  const contrast = (a: string, b: string) => {
    const [light, dark] = [luminanceOf(a), luminanceOf(b)].sort((x, y) => y - x) as [number, number]
    return (light + 0.05) / (dark + 0.05)
  }

  it('reads hex in both lengths', () => {
    expect(luminanceOf('#000000')).toBe(0)
    expect(luminanceOf('#ffffff')).toBe(1)
    expect(luminanceOf('#fff')).toBe(1)
    expect(luminanceOf(FALLBACK_COLOR)).toBeCloseTo(0.3595, 4)
  })

  it('turns with the background, not with the colour scheme', () => {
    expect(readableInkOn('#bdbd28')).toBe('#000000')
    expect(readableInkOn('#2828bd')).toBe('#ffffff')
  })

  it('clears 4.5:1 on every colour an avatar can be painted', () => {
    const wheel = new Set<string>()
    for (let uid = 0; uid < 1000; uid++) {
      const background = collabColor(uid)
      wheel.add(background)
      expect(contrast(readableInkOn(background), background)).toBeGreaterThanOrEqual(4.5)
    }
    // The whole wheel, not a sample of it.
    expect(wheel.size).toBeGreaterThanOrEqual(360)
    expect(contrast(readableInkOn(FALLBACK_COLOR), FALLBACK_COLOR)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('peerLabel', () => {
  const peer = { clientId: 1, name: 'Wolfgang Ziegler', color: '#abc', isSelf: false }

  it('names a human by their account name', () => {
    expect(peerLabel(peer)).toBe('Wolfgang Ziegler')
  })

  it('names an agent peer by its full attribution', () => {
    expect(peerLabel({ ...peer, name: 'editor1', via: 'Claude Code' }))
      .toBe('editor1 via Claude Code')
  })

  it('marks the local peer', () => {
    expect(peerLabel({ ...peer, isSelf: true })).toBe('Wolfgang Ziegler (you)')
    expect(peerLabel({ ...peer, name: 'editor1', via: 'Claude Code', isSelf: true }))
      .toBe('editor1 via Claude Code (you)')
  })
})

describe('peerProfilePath', () => {
  const peer = { clientId: 1, name: 'Wolfgang Ziegler', color: '#abc', isSelf: false, uid: 3 }

  it('points a person at their Drupal profile', () => {
    expect(peerProfilePath(peer)).toBe('/user/3')
    expect(peerProfilePath({ ...peer, isSelf: true })).toBe('/user/3')
  })

  it('gives an agent peer no profile, though it carries its owner uid', () => {
    expect(peerProfilePath({ ...peer, via: 'Claude' })).toBeUndefined()
  })

  it('gives a peer with no account none either', () => {
    expect(peerProfilePath({ ...peer, uid: undefined })).toBeUndefined()
    expect(peerProfilePath({ ...peer, uid: 0 })).toBeUndefined()
  })
})

describe('samePresence', () => {
  const states = [{ clientId: 3, user: { name: 'Me', color: '#def', uid: 1 } }, { clientId: 5, user: { name: 'Alf', color: '#123' } }]

  it('reads a caret move as no change', () => {
    const moved = states.map(state => ({ ...state, cursor: { anchor: 1, head: 1 } }))
    expect(samePresence(presenceFromStates(states, 3, true), presenceFromStates(moved, 3, true))).toBe(true)
  })

  it('tells a joined, renamed or recoloured peer apart', () => {
    const before = presenceFromStates(states, 3, true)
    expect(samePresence(before, presenceFromStates([...states, { clientId: 9, user: { name: 'Bea' } }], 3, true))).toBe(false)
    expect(samePresence(before, presenceFromStates([states[0]!, { clientId: 5, user: { name: 'Alfred', color: '#123' } }], 3, true))).toBe(false)
    expect(samePresence(before, presenceFromStates([states[0]!, { clientId: 5, user: { name: 'Alf', color: '#456' } }], 3, true))).toBe(false)
  })

  it('tells a peer whose picture arrived apart', () => {
    const pictured = [states[0]!, { clientId: 5, user: { name: 'Alf', color: '#123', picture: 'http://drupal.test/files/styles/openkb_avatar/public/alf.webp' } }]
    expect(samePresence(presenceFromStates(states, 3, true), presenceFromStates(pictured, 3, true))).toBe(false)
  })
})

describe('presenceFromStates', () => {
  it('maps states to peers, self first, rest ordered by clientId', () => {
    const peers = presenceFromStates([
      { clientId: 7, user: { name: 'Bea', color: '#abc' } },
      { clientId: 3, user: { name: 'Me', color: '#def' } },
      { clientId: 5, user: { name: 'Alf', color: '#123' } },
    ], 3, true)
    expect(peers.map(p => p.clientId)).toEqual([3, 5, 7])
    expect(peers[0]).toMatchObject({ name: 'Me', isSelf: true })
    expect(peers[1]).toMatchObject({ name: 'Alf', isSelf: false })
  })

  it('falls back for peers that have not published a user object yet', () => {
    const [peer] = presenceFromStates([{ clientId: 1 }], null, true)
    expect(peer).toMatchObject({ name: 'Someone', color: '#94a3b8', isSelf: false })
    expect(peer!.uid).toBeUndefined()
    expect(peer!.via).toBeUndefined()
  })

  it('carries the account uid and the agent via label through', () => {
    const [peer] = presenceFromStates(
      [{ clientId: 2, user: { name: 'fago', uid: 7, via: 'Claude' } }],
      null,
      true,
    )
    expect(peer!.uid).toBe(7)
    expect(peer!.via).toBe('Claude')
  })

  it('carries a person\'s picture through, and drops one an agent publishes', () => {
    const picture = 'http://drupal.test/files/styles/openkb_avatar/public/pictures/fago.png.avif?itok=abc'
    const [person, agent] = presenceFromStates([
      { clientId: 1, user: { name: 'fago', uid: 7, picture } },
      { clientId: 2, user: { name: 'fago', uid: 7, via: 'Claude', picture } },
    ], null, true)
    expect(person!.picture).toBe(picture)
    expect(agent!.picture).toBeUndefined()
  })

  it('drops every picture for a reader who may not see profiles', () => {
    const picture = 'http://drupal.test/files/styles/openkb_avatar/public/pictures/fago.png.avif?itok=abc'
    const peers = presenceFromStates([
      { clientId: 1, user: { name: 'fago', uid: 7, picture } },
      { clientId: 2, user: { name: 'jdoe', uid: 8, picture } },
    ], 1, false)
    expect(peers.map(peer => peer.picture)).toEqual([undefined, undefined])
  })

  it.each([
    ['another image style', 'http://drupal.test/files/styles/large/public/x.png'],
    ['the original upload', 'http://drupal.test/files/pictures/x.png'],
    ['a relative URL', '/files/styles/openkb_avatar/public/x.png'],
    ['a data URL', 'data:image/png;base64,AAAA'],
    ['a non-string', { src: 'http://drupal.test/files/styles/openkb_avatar/public/x.png' }],
  ])('drops a picture that is %s', (_label, picture) => {
    const [peer] = presenceFromStates(
      [{ clientId: 1, user: { name: 'fago', uid: 7, picture: picture as string } }],
      null,
      true,
    )
    expect(peer!.picture).toBeUndefined()
  })

})

describe('profileAvatarPicture', () => {
  const styled = '/files/styles/openkb_avatar/public/pictures/jdoe.png.avif?itok=abc'

  it('absolutises a relative picture onto the browser-facing origin', () => {
    const profile = { content: { props: { pictureUrl: styled } } }
    expect(profileAvatarPicture(profile, 'http://drupal.test/')).toBe(`http://drupal.test${styled}`)
  })

  it('keeps a picture URL Drupal already made absolute', () => {
    const absolute = `https://files.example${styled}`
    expect(profileAvatarPicture({ content: { props: { pictureUrl: absolute } } }, 'http://drupal.test')).toBe(absolute)
  })

  it('answers no picture for an account without one or a failed read', () => {
    expect(profileAvatarPicture({ content: { props: {} } }, 'http://drupal.test')).toBeUndefined()
    expect(profileAvatarPicture({}, 'http://drupal.test')).toBeUndefined()
  })
})
