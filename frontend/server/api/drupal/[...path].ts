import { defineEventHandler, getRouterParams, getQuery, getHeader, readRawBody, createError } from 'h3'
import { drupalBaseUrl } from '../../utils/drupal'
import { forwardedAuthHeaders } from '../../utils/actor'
import { fetchUpstream, relaySetCookie, upstreamError } from '../../utils/upstream'
import { drupalPath } from '../../utils/drupal-proxy'

/**
 * Forwards the allowlisted Drupal API paths under the caller's own session
 * or token, JSON only, with the caller's own CSRF token (ADR 0019);
 * `/api/drupal-ce` does the same for CE pages. No logic here.
 */

/** A Drupal API path this route forwards, and the requests it forwards there. */
interface ForwardedPath {
  path: RegExp
  /** The only methods forwarded; all of them when unset. */
  methods?: string[]
  /** Whether only a session cookie is forwarded, no agent token. */
  sessionOnly?: boolean
}

/**
 * The Drupal API paths this route forwards:
 * - everything under `openkb/`
 * - the invite collection and single invites, not their relationship routes
 * - single user accounts, not the collection or their relationship routes:
 *   only the session's PATCH, as the app writes its own `preferred_langcode`
 * - the OpenKB update status, as JSON
 */
const FORWARDED_PATHS: ForwardedPath[] = [
  { path: /^openkb\// },
  { path: /^admin\/reports\/openkb-update$/ },
  { path: /^jsonapi\/openkb_invite\/openkb_invite(?:\/[0-9a-f-]+)?$/ },
  { path: /^jsonapi\/user\/user\/[0-9a-f-]+$/, methods: ['PATCH'], sessionOnly: true },
]

/** JSON and JSON:API, with any parameters the media type carries. */
const JSON_TYPE = /^application\/(?:json|vnd\.api\+json)\s*(?:;|$)/i

/** Whether a media-type header names JSON. `*_/_*` does not count. */
function isJson(header: string | undefined): boolean {
  return !!header && header.split(',').some(type => JSON_TYPE.test(type.trim()))
}

/**
 * The path to forward, if this route serves it: an allowlisted one, for this
 * method and auth carrier, through {@link drupalPath}, which refuses dot
 * segments rather than resolving them — `openkb/../user/1` passes any prefix
 * test and reaches Drupal as `/user/1`.
 */
function forwardable(param: string, method: string, auth: Record<string, string>): string | undefined {
  const path = drupalPath(param)
  if (path === undefined) {
    return undefined
  }
  const allowed = FORWARDED_PATHS.some(entry =>
    entry.path.test(path)
    && (!entry.methods || entry.methods.includes(method))
    && (!entry.sessionOnly || !auth.Authorization),
  )
  return allowed ? path : undefined
}

export default defineEventHandler(async (event) => {
  const method = event.method
  const auth = forwardedAuthHeaders(event)
  const params = getRouterParams(event).path ?? ''
  const path = forwardable(Array.isArray(params) ? params.join('/') : params, method, auth)
  if (path === undefined) {
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  }

  if (Object.keys(auth).length === 0) {
    throw createError({ statusCode: 401, statusMessage: 'Authentication required' })
  }
  if (!isJson(getHeader(event, 'accept'))) {
    throw createError({ statusCode: 406, statusMessage: 'This route answers JSON only' })
  }

  const reads = method === 'GET' || method === 'HEAD'

  const contentType = getHeader(event, 'content-type')
  const body = reads ? undefined : await readRawBody(event)
  if (body !== undefined && !isJson(contentType)) {
    throw createError({ statusCode: 415, statusMessage: 'This route accepts JSON only' })
  }

  const qs = new URLSearchParams(getQuery(event) as Record<string, string>).toString()
  const res = await fetchUpstream(`${drupalBaseUrl()}/${path}${qs ? '?' + qs : ''}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined && contentType ? { 'Content-Type': contentType } : {}),
      ...auth,
    },
    body,
  })
  relaySetCookie(event, res)
  if (!res.ok) throw await upstreamError(res, `drupal ${method} /${path}`)
  // A delete answers with no body; null passes the 204 on.
  if (res.status === 204) return null

  const answered = res.headers.get('content-type')
  if (!isJson(answered ?? undefined)) {
    console.error(`[upstream] drupal ${method} /${path} answered ${answered ?? 'no content type'}`)
    throw createError({ statusCode: 502, statusMessage: 'Upstream did not answer JSON' })
  }
  return res.json()
})
