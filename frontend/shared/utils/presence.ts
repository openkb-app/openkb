/**
 * The awareness `user` object and its render mapping for the editor's
 * collaborator strip: raw awareness states (the same ones feeding the peer
 * count and the carets) → a render-ready peer list. Pure functions — no
 * awareness wiring here.
 *
 * Shared, not client-side: the server publishes awareness too. An agent peer
 * joining a session (server/utils/agent-peer.ts) builds its `user` object from
 * the same shape and the same {@link collabColor}, so a bot in the strip is
 * indistinguishable in kind from a browser peer — only its `via` label sets it
 * apart.
 */

import { ownedLabel } from './attribution'
import { backendUrl } from './user'

/** The `user` object a client publishes into its awareness state. */
export interface AwarenessUser {
  name?: string
  color?: string
  /** Drupal uid of the account behind the peer — what {@link peerProfilePath}
   *  points at. Absent for a peer that has not resolved an account. */
  uid?: number
  /** Agent sessions acting for a user (OKB-61) publish the acting label,
   *  e.g. `via: 'claude'` → rendered as "fago via claude". */
  via?: string
  /** The account picture in the `openkb_avatar` image style. A person's session
   *  publishes it; an agent's does not. */
  picture?: string
}

/** One entry of the provider's awareness `states` array. */
export interface AwarenessPeerState {
  clientId: number
  user?: AwarenessUser
  [key: string | number]: unknown
}

/** The state a server-side peer publishes: a `user`, plus where it last wrote or placed its caret. */
export interface AgentPeerState {
  user: AwarenessUser
  /** Where the peer last wrote or placed its caret, as the editor's caret plugin reads it. */
  cursor?: PeerCursor
}

/** A caret as awareness carries it: two `Y.RelativePosition`s in JSON form. */
export interface PeerCursor {
  anchor: unknown
  head: unknown
}

/** A connected peer as the presence strip renders it. */
export interface PresencePeer {
  clientId: number
  name: string
  color: string
  isSelf: boolean
  uid?: number
  via?: string
  /** Set on a person only: an agent wears its own mark, not its owner's face. */
  picture?: string
}

export const FALLBACK_NAME = 'Someone'
/** Awareness colour for a peer whose session published none. An identity
    colour, not a theme one — it names a person, so no brand token applies. */
export const FALLBACK_COLOR = '#94a3b8'

/**
 * Stable per-user awareness color, derived from the Drupal uid via the
 * golden-angle hue walk — adjacent uids land far apart on the wheel. This is
 * the single color source for carets, per-field indicators and the presence
 * strip alike (published once into the awareness `user` object).
 *
 * `#rrggbb`: the collaboration caret accepts no other notation.
 */
export function collabColor(uid: number): string {
  const hue = Math.round((uid * 137.508) % 360)
  const [s, l] = [0.65, 0.45]
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  const wheel: [number, number, number][] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]]
  return '#' + wheel[Math.floor(hue / 60) % 6]!
    .map(channel => Math.round((channel + m) * 255).toString(16).padStart(2, '0'))
    .join('')
}

/** A `#rgb` or `#rrggbb` colour as 0-1 sRGB channels. */
function srgbOf(color: string): [number, number, number] {
  const hex = color.replace('#', '')
  const full = hex.length === 3 ? [...hex].map(digit => digit + digit).join('') : hex
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255) as [number, number, number]
}

/** WCAG relative luminance of a colour. */
export function luminanceOf(color: string): number {
  const [r, g, b] = srgbOf(color).map(channel =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Ink for a letter on an identity colour, in either scheme: black or white,
 * whichever the background is further from. Either alone fails half the wheel;
 * crossing over here keeps the worse of the two at 4.5:1.
 */
export function readableInkOn(color: string): string {
  return luminanceOf(color) > 0.179 ? '#000000' : '#ffffff'
}

/** Up-to-two-letter initials for an avatar: first letters of the first two words. */
export function initialsOf(name: string): string {
  const letters = name
    .split(/\s+/)
    .map(word => [...word][0])
    .filter((c): c is string => !!c && /\p{L}|\p{N}/u.test(c))
  return letters.slice(0, 2).join('').toUpperCase() || '?'
}

/**
 * How a peer is named wherever the strip cannot show a name: the avatar's
 * accessible name and its tooltip.
 */
export function peerLabel(peer: PresencePeer, viewerUid?: number | null): string {
  const name = ownedLabel(peer, viewerUid)
  return peer.isSelf ? `${name} (you)` : name
}

/**
 * Where a peer's avatar leads: Drupal's profile for the account behind it.
 *
 * Only a person has one. An agent peer carries its owner's uid (it *is* that
 * account) but is not that person sitting there, so it stays label-only — as
 * does anyone whose session resolved no account.
 */
export function peerProfilePath(peer: PresencePeer): string | undefined {
  return peer.uid && !peer.via ? `/user/${peer.uid}` : undefined
}

/** The image style a published picture must come in. */
export const AVATAR_IMAGE_STYLE = 'openkb_avatar'

/**
 * Whether an awareness picture is an avatar Drupal styled. A client sets its
 * own awareness, so anything else could be any image a peer chose. The page
 * CSP `img-src` limits the hosts.
 *
 * @param picture - The `picture` a peer published.
 */
export function isAvatarPicture(picture: unknown): picture is string {
  if (typeof picture !== 'string') return false
  try {
    const url = new URL(picture)
    return ['http:', 'https:'].includes(url.protocol)
      && url.pathname.includes(`/styles/${AVATAR_IMAGE_STYLE}/`)
  }
  catch {
    return false
  }
}

/** An account's custom element, as the CE API serves it: just the prop read here. */
export interface CeUserProfile {
  content?: { props?: { pictureUrl?: string } }
}

/**
 * The styled picture off an account's custom element, absolute on the backend
 * origin.
 *
 * @param profile - The CE API answer for `/user/<uid>`.
 * @param base - The browser-facing Drupal origin.
 */
export function profileAvatarPicture(profile: CeUserProfile, base: string | null | undefined): string | undefined {
  const url = profile.content?.props?.pictureUrl
  if (!url) return undefined
  return url.startsWith('/') ? backendUrl(base, url) : url
}

/**
 * Awareness states → presence list. Every connected client is one peer (self
 * included, flagged and sorted first); order is otherwise stable by clientId
 * so avatars don't shuffle on unrelated awareness updates.
 *
 * A picture stays only on a person, only if it passes {@link isAvatarPicture},
 * and only when the reader may see profiles.
 */
export function presenceFromStates(
  states: AwarenessPeerState[],
  selfClientId: number | null,
  showPictures: boolean,
): PresencePeer[] {
  return states
    .map((state) => {
      const user = state.user ?? {}
      return {
        clientId: state.clientId,
        name: user.name ?? FALLBACK_NAME,
        color: user.color ?? FALLBACK_COLOR,
        isSelf: state.clientId === selfClientId,
        ...(user.uid ? { uid: user.uid } : {}),
        ...(user.via ? { via: user.via } : {}),
        ...(showPictures && !user.via && isAvatarPicture(user.picture) ? { picture: user.picture } : {}),
      }
    })
    .sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.clientId - b.clientId)
}

/**
 * Whether two presence lists name the same peers the same way. Awareness
 * changes on every caret move of every peer; a list that reads the same must
 * keep its identity, or everything rendered from it re-renders per keystroke.
 */
export function samePresence(a: readonly PresencePeer[], b: readonly PresencePeer[]): boolean {
  return a.length === b.length && a.every((peer, i) => {
    const other = b[i]!
    return peer.clientId === other.clientId && peer.name === other.name && peer.color === other.color
      && peer.isSelf === other.isSelf && peer.uid === other.uid && peer.via === other.via
      && peer.picture === other.picture
  })
}

