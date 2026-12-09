import { createHash } from 'node:crypto'
import type { CommitOutcome } from '../utils/commit'
import { TtlCache } from '../utils/ttl-cache'
import { COLLAB_DRUPAL_TIMEOUT_MS } from '../utils/collab-timing'
import { noEditAccessReason, noFieldAccessReason } from '#shared/utils/collab-auth'
import { admits, joinAccessUrl, parseJoinAnswer, type JoinAccount } from '../utils/collab-join'
import { isCrossSiteRequest } from '../utils/cross-site'
import { isSessionCsrfToken } from '../utils/csrf'
import { nodeIdOfDocument } from './seeding'

/** What one join-access read tells the gate about a cookie and a node. */
interface JoinAccess {
  /** Node update, as Drupal decided it for this account. */
  allowed: boolean
  /** Session fields this account may not edit; null when Drupal did not say. */
  denied: string[] | null
  /** The account behind the cookie, as Drupal names it. */
  user: JoinAccount | null
}

/** How long a join-access answer is reused for keystroke-time checks. */
const CACHE_TTL_MS = 60_000

/**
 * The statuses that mean Drupal decided this session may not edit this node.
 * A non-OK status outside this set never reached the access system.
 */
const ACCESS_DENIAL_STATUSES = new Set([401, 403])

/** The handshake payload `admit` reads. */
export interface Handshake {
  documentName: string
  token: string
  requestHeaders: unknown
}

/**
 * Who may join a document: Drupal's join gate
 * (`GET /openkb/node/<nid>/join-access`), asked with the session cookie of
 * the WS handshake. It answers node update access, the session fields this
 * account may not edit, and who the account is.
 */
export class JoinGate {
  private readonly editPermCache = new TtlCache<string, JoinAccess>(CACHE_TTL_MS)

  /**
   * Most recent authenticated peer cookie per document, re-verified before a
   * checkpoint nobody triggered. Never a write carrier.
   */
  private readonly sessionCookies = new Map<string, string>()

  constructor(
    private readonly drupalUrl: string,
    private readonly closeConnections: (documentName: string) => void,
  ) {}

  /**
   * Admits a handshake, or throws the refusal hocuspocus sends the client.
   *
   * Identity comes from the HttpOnly session cookie. The handshake token is the
   * session's CSRF token (ADR 0019), never a credential: agents join
   * in-process (ADR 0003). Hocuspocus sends `err.reason` to the client, so a
   * refusal the client must tell apart carries one.
   *
   * @returns The account Drupal named for the cookie.
   */
  async admit({ documentName, token, requestHeaders }: Handshake): Promise<JoinAccount | null> {
    const match = /^node:(\d+)$/.exec(documentName)
    if (!match) {
      throw new Error(`Document namespace not allowed: ${documentName}`)
    }
    const nid = Number(match[1])
    if (!Number.isFinite(nid) || nid <= 0) {
      throw new Error(`Invalid node id in document name: ${documentName}`)
    }

    const headers = new Headers(requestHeaders as unknown as HeadersInit)
    // The cookie rides any handshake the browser opens, a foreign page's too.
    if (isCrossSiteRequest(headers)) {
      throw new Error(`Cross-site handshake from ${headers.get('origin')}`)
    }
    const cookie = headers.get('cookie') || ''
    if (!cookie) {
      throw new Error('Authentication required: no session cookie')
    }
    // Drupal did not answer: a refusal of the moment, not of the account, and
    // nothing is cached, so a retry is granted once Drupal is back.
    const unreachable = () => {
      const reason = 'Could not reach the site to check your access — try again in a moment.'
      return Object.assign(new Error(reason), { reason })
    }
    const csrfOk = await isSessionCsrfToken(cookie, token).catch(() => { throw unreachable() })
    if (!csrfOk) {
      const reason = 'This editing session takes the browser session with its CSRF token only.'
      throw Object.assign(new Error(reason), { reason })
    }

    const { allowed, denied, user, reachable } = await this.canEdit(nid, cookie)
    if (!reachable) throw unreachable()
    if (!allowed) {
      // A cookie Drupal no longer honours resolves to anonymous: a sign-in
      // problem, so no `reason` and the client keeps "Not signed in".
      if (!user || !user.uid) {
        throw new Error(`Session not authenticated for node ${nid}`)
      }
      throw Object.assign(new Error(noEditAccessReason(nid)), { reason: noEditAccessReason(nid) })
    }
    // A field this account may not edit must not be reachable through the
    // shared document either; a missing answer is refused too.
    if (!admits({ update: allowed, denied })) {
      const reason = noFieldAccessReason(nid, denied)
      throw Object.assign(new Error(reason), { reason })
    }
    // An auto-checkpoint re-verifies this cookie before it writes.
    this.sessionCookies.set(documentName, cookie)
    return user
  }

  /**
   * May this session edit this node — and did Drupal actually say so?
   *
   * `reachable` tells "Drupal said no" from "Drupal did not answer"; only the
   * first closes sockets and refuses reconnects, so an outage is no mass
   * revocation. Only a status Drupal decided access with is a denial: a 200
   * without update, a 401, a 403. A 429, 5xx or a 404 from a route not
   * mounted yet is unreachable, and is never cached.
   */
  async canEdit(
    nid: number,
    cookie: string,
    fresh = false,
  ): Promise<JoinAccess & { reachable: boolean }> {
    const key = cacheKey(cookie, nid)
    const hit = this.editPermCache.get(key)
    if (!fresh && hit) {
      return { ...hit, reachable: true }
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (cookie) headers.Cookie = cookie

    const access: JoinAccess = { allowed: false, denied: null, user: null }
    try {
      const res = await fetch(joinAccessUrl(this.drupalUrl, nid), { headers, signal: AbortSignal.timeout(COLLAB_DRUPAL_TIMEOUT_MS) })
      if (!res.ok && !ACCESS_DENIAL_STATUSES.has(res.status)) {
        console.error(`[collab] join-access check unreachable: HTTP ${res.status} for node ${nid}`)
        return { allowed: false, denied: null, user: null, reachable: false }
      }
      if (res.ok) {
        const answer = parseJoinAnswer(await res.json())
        access.allowed = answer.update
        access.denied = answer.denied
        access.user = answer.account
      }
    }
    catch (err) {
      console.error('[collab] join-access check failed:', (err as Error).message)
      return { allowed: false, denied: null, user: null, reachable: false }
    }

    this.editPermCache.set(key, access)
    return { ...access, reachable: true }
  }

  /**
   * Whether the document's captured session still holds, asked of Drupal
   * past the cache.
   *
   * - A checkpoint makes a session's keystrokes durable, so a logged-out or
   *   revoked session must not write.
   * - A session that died has its sockets closed: its peers learn now, not
   *   when their work is dropped.
   * - An unreachable Drupal skips this checkpoint only (`error`); on the last
   *   peer's checkpoint the commit service asks again, bounded.
   */
  async sessionStillValid(documentName: string): Promise<true | CommitOutcome> {
    const cookie = this.sessionCookies.get(documentName)
    // An agent's session holds no cookie; its access was checked when it
    // entered the session.
    if (!cookie) return true
    const nid = nodeIdOfDocument(documentName)
    if (!Number.isFinite(nid)) return true

    const { allowed, reachable } = await this.canEdit(nid, cookie, true)
    if (!reachable) {
      console.error(`[collab] ${documentName}: could not re-verify the captured session, checkpoint skipped`)
      return 'error'
    }
    if (!allowed) {
      this.sessionCookies.delete(documentName)
      this.closeConnections(documentName)
      console.error(`[collab] ${documentName}: captured session no longer valid, connections closed`)
      return 'unauthenticated'
    }
    return true
  }

  /** Drops the captured cookie of an unloaded document, and expired answers. */
  release(documentName: string): void {
    this.editPermCache.sweep()
    this.sessionCookies.delete(documentName)
  }
}

/** The cache key of a cookie and a node; the cookie only as a hash. */
function cacheKey(cookie: string | undefined, nid: number): string {
  const hash = createHash('sha256').update(cookie ?? '').digest('hex').slice(0, 16)
  return `${hash}:${nid}`
}
