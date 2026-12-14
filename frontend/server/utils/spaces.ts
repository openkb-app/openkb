import type { H3Event } from 'h3'
import { createError } from 'h3'
import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import { drupalFetch, sitePermissions, JSONAPI_PAGE_SIZE } from './drupal'
import { UPSTREAM_UNAVAILABLE } from './upstream'
import { forwardedAuthHeaders } from './actor'
import { atLeast } from './space-access'
import {
  SPACE_TYPE,
  SPACE_CREATE_PERMISSION,
  spaceSlug,
  type KbSpaceDetail,
  type KbSpaceMember,
  type KbSpaceReadAccess,
  type KbSpaceSummary,
  type KbSpaceTrust,
} from '#shared/utils/kb-spaces'
import { sanitiseOutline, type KbNavNode, type KbSpaceListItem, type Outline } from '#shared/utils/kb-outline'

/**
 * Spaces as the frontend reads and writes them.
 *
 * A space is an `openkb_space` entity; its roster lives on the space itself in
 * three multi-value user references, ranked — `managers` (manage + write),
 * `members` (write) and `viewers` (read only). The space is the aggregate
 * root: one JSON:API PATCH replaces the whole roster, which is exactly the
 * granularity the decoupled members form works at.
 *
 * A space's URL is its path alias, which Drupal writes from the name; the
 * slug every read here is keyed by is that alias without its leading slash.
 *
 * Every call forwards the caller's auth carrier, so Drupal decides what is
 * readable and writable. One space is one read (`GET /openkb/spaces?outline=`):
 * detail, roster and page tree, shared by every caller of the same level in
 * the space. Whether the caller manages a space is on the space list
 * (`canManage`), not on that read.
 *
 * The page tree is the one write that is not a space PATCH: it has a Drupal
 * route of its own (`PUT /openkb/space/<id>/outline`) answering to whether the
 * caller may restructure the space rather than to whether it may administer it.
 */

/** A space of `GET /openkb/spaces?navigation=1`; `?outline=` adds tree and roster. */
interface NavigationSpace {
  uuid: string
  id: number
  slug: string
  name: string
  description: string
  access: 'read' | 'write' | 'manage'
  moderated: boolean
  agent_review: boolean
  trust: KbSpaceTrust
  read_access: KbSpaceReadAccess
  pageCount: number
  outline?: unknown[]
  tree?: KbNavNode[]
  managers?: KbSpaceMember[]
  members?: KbSpaceMember[]
  viewers?: KbSpaceMember[]
}

/** The summary fields of a space of Drupal's answer. */
function toSummary(space: NavigationSpace): KbSpaceSummary & { pageCount: number } {
  return {
    id: space.uuid,
    internalId: space.id,
    name: space.name,
    slug: space.slug,
    description: space.description,
    readAccess: space.read_access,
    moderation: space.moderated,
    agentReview: space.agent_review,
    trust: space.trust ?? 'normal',
    pageCount: space.pageCount ?? 0,
  }
}

/** A space of Drupal's answer, as the chrome reads it. */
function toListItem(space: NavigationSpace): KbSpaceListItem {
  return {
    ...toSummary(space),
    canManage: holds(space.access, 'manage'),
    canWrite: holds(space.access, 'write'),
  }
}

/** Reads `GET /openkb/spaces` with the given query. */
async function readNavigation(event: H3Event, query: string): Promise<NavigationSpace[]> {
  const json = await drupalFetch<{ spaces?: NavigationSpace[] }>(event, `/openkb/spaces?${query}`, {
    headers: { Accept: 'application/json' },
  })
  return json.spaces ?? []
}

/** Every space the session may read, with its page count; no trees. */
export async function listSpaceNavigation(event: H3Event): Promise<KbSpaceListItem[]> {
  return (await readNavigation(event, 'navigation=1')).map(toListItem)
}

/**
 * One space by its slug, with roster and page tree: null for a slug of no
 * space the session may read.
 *
 * The tree holds drafts for the space's writers only.
 */
export async function readSpace(event: H3Event, slug: string): Promise<KbSpaceDetail | null> {
  const [space] = await readNavigation(event, `outline=${encodeURIComponent(`/${slug}`)}`)
  if (!space) {
    return null
  }
  return {
    ...toSummary(space),
    outline: sanitiseOutline(space.outline ?? []),
    tree: space.tree ?? [],
    managers: space.managers ?? [],
    members: space.members ?? [],
    viewers: space.viewers ?? [],
  }
}

/** Whether an access level from the map reaches `minimum`. Absent reads as "no". */
function holds(access: string | undefined, minimum: 'write' | 'manage'): boolean {
  return access !== undefined && atLeast(access as 'read' | 'write' | 'manage', minimum)
}

/**
 * Whether the session may create a space.
 *
 * Off the permissions Drupal reports for the session
 * ({@link sitePermissions}), {@link SPACE_CREATE_PERMISSION} among them —
 * shared with the rest of the chrome's answers, so the read happens once. A
 * request carrying no auth carrier is answered "no" without asking: the
 * resource is granted to authenticated roles only, so an anonymous read is a
 * denial Drupal logs.
 */
export async function canCreateSpace(event: H3Event): Promise<boolean> {
  if (Object.keys(forwardedAuthHeaders(event)).length === 0) return false
  return (await sitePermissions(event))[SPACE_CREATE_PERMISSION] === true
}

/** What a creation surface supplies for a new space. */
export interface NewSpace {
  name: string
  description?: string
  readAccess?: KbSpaceReadAccess
  moderation?: boolean
  agentReview?: boolean
}

/**
 * Creates one space via a plain JSON:API POST; answers its id and URL slug.
 *
 * The entity does the work: it gates the create, refuses a name whose URL is
 * taken, and puts the creator on the managers roster. Every policy flag has a
 * field default, so each is sent only when the surface set it. The slug comes
 * back off the saved space — its path alias — and is what to navigate to; the
 * space page loads its own roster.
 */
export async function createSpace(event: H3Event, space: NewSpace): Promise<{ id: string, slug: string }> {
  const attributes: Record<string, unknown> = { label: space.name }
  if (space.description) attributes.description = space.description
  if (space.readAccess) attributes.read_access = space.readAccess
  // `false` is a real choice — compare against undefined, not truthiness.
  if (space.moderation !== undefined) attributes.field_kb_moderation = space.moderation
  if (space.agentReview !== undefined) attributes.field_kb_agent_review = space.agentReview

  const json = await drupalFetch<{ data?: { id: string, attributes?: { path?: { alias?: string | null } | null } } }>(event, '/jsonapi/openkb_space/openkb_space', {
    method: 'POST',
    body: JSON.stringify({ data: { type: SPACE_TYPE, attributes } }),
  })
  const uuid = json.data?.id
  const slug = spaceSlug(json.data?.attributes?.path?.alias ?? '')
  if (!uuid || !slug) {
    // A 2xx without the space is a broken upstream contract, not a user error.
    throw createError({ statusCode: 503, statusMessage: UPSTREAM_UNAVAILABLE })
  }
  return { id: uuid, slug }
}

/** What a space settings write may change — roster, description, policies. */
export interface SpaceSettings {
  managers?: string[]
  members?: string[]
  viewers?: string[]
  description?: string
  readAccess?: KbSpaceReadAccess
  moderation?: boolean
  agentReview?: boolean
  trust?: KbSpaceTrust
}

/**
 * A space UUID from whatever a caller addressed the space with.
 *
 * Both forms come from real invocation contexts: the space landing page and the
 * sidebar know their slug, a space picker knows the UUID. A UUID passes through
 * unresolved — Drupal rejects one that is not a space — and anything else is
 * looked up as a slug, so an unknown space fails here with a 404 instead of as a
 * validation error on the write.
 */
export async function resolveSpaceId(event: H3Event, space: string): Promise<string> {
  if (UUID.test(space)) return space
  const found = await readSpace(event, space)
  if (!found) throw createError({ statusCode: 404, statusMessage: 'Space not found' })
  return found.id
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Replaces a space's page tree and returns the tree as stored.
 *
 * Whole-tree is the point: one write per drag, touching no page. `expect` is
 * the tree the caller believes the field holds, and Drupal refuses the write
 * outright when it no longer does — so a drag that lost a race is reported
 * rather than carrying away the winner's reorganisation.
 *
 * Nothing is validated here: the shape contract (ids unique, every id an
 * page of this space) is a constraint on the `outline` field, so a bad tree
 * comes back as Drupal's 422 whichever door it arrived through.
 */
export async function writeOutline(
  event: H3Event,
  id: number,
  outline: Outline,
  expect: Outline,
): Promise<Outline> {
  const json = await drupalFetch<{ outline?: unknown }>(
    event,
    `/openkb/space/${id}/outline`,
    {
      method: 'PUT',
      // The outline payload is not a JSON:API document, so it does not claim
      // the media type drupalFetch defaults to.
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outline, expect }),
    },
  )
  return sanitiseOutline(Array.isArray(json?.outline) ? json.outline : [])
}

/**
 * The JSON:API PATCH body for a space settings write.
 *
 * Roster fields are replaced whole, which is last-write-wins: two managers
 * editing the same space concurrently overwrite each other. At team scale that
 * is the accepted trade — the alternative is per-reference add/remove semantics
 * JSON:API does not offer for multi-value fields. A key left out of `settings`
 * is left out of the body, so a settings write never rewrites the roster.
 */
export function spacePatchBody(uuid: string, settings: SpaceSettings) {
  const refs = (ids: string[]) => ({ data: ids.map(id => ({ type: 'user--user', id })) })
  const relationships: Record<string, unknown> = {}
  if (settings.managers) relationships.managers = refs(settings.managers)
  if (settings.members) relationships.members = refs(settings.members)
  if (settings.viewers) relationships.viewers = refs(settings.viewers)

  const attributes: Record<string, unknown> = {}
  // An emptied description is a change — compare against undefined.
  if (settings.description !== undefined) attributes.description = settings.description
  if (settings.readAccess) attributes.read_access = settings.readAccess
  // Compared against undefined, not truthiness: `false` is the whole point of
  // the policy flags and must reach Drupal.
  if (settings.moderation !== undefined) attributes.field_kb_moderation = settings.moderation
  if (settings.agentReview !== undefined) attributes.field_kb_agent_review = settings.agentReview
  if (settings.trust) attributes.field_kb_trust = settings.trust

  const data: Record<string, unknown> = { type: SPACE_TYPE, id: uuid }
  if (Object.keys(attributes).length) data.attributes = attributes
  if (Object.keys(relationships).length) data.relationships = relationships

  return { data }
}

/**
 * The UUIDs of the accounts with these uids, as the caller may view them;
 * a uid it may not view is absent.
 */
export async function userUuids(event: H3Event, uids: number[]): Promise<Map<number, string>> {
  const uuids = new Map<number, string>()
  if (uids.length === 0) {
    return uuids
  }
  const params = new DrupalJsonApiParams()
    .addFields('user--user', ['drupal_internal__uid'])
    .addFilter('drupal_internal__uid', uids.map(String), 'IN')
    .addPageLimit(JSONAPI_PAGE_SIZE)
  const json = await drupalFetch<{ data?: Array<{ id: string, attributes: { drupal_internal__uid?: number } }> }>(
    event,
    `/jsonapi/user/user?${params.getQueryString({ encodeValuesOnly: true })}`,
  )
  for (const user of json.data ?? []) {
    const uid = user.attributes.drupal_internal__uid
    if (uid) {
      uuids.set(uid, user.id)
    }
  }
  return uuids
}

/** Writes a space's settings and returns the space as it now stands; null once unreadable. */
export async function writeSpace(
  event: H3Event,
  space: { id: string, slug: string },
  settings: SpaceSettings,
): Promise<KbSpaceDetail | null> {
  await drupalFetch(event, `/jsonapi/openkb_space/openkb_space/${space.id}`, {
    method: 'PATCH',
    body: JSON.stringify(spacePatchBody(space.id, settings)),
  })
  return readSpace(event, space.slug)
}
