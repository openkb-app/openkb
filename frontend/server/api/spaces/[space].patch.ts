import { createError, defineEventHandler, getRouterParam, readBody } from 'h3'
import type { H3Event } from 'h3'
import { ACCOUNT_LOOKUP_LIMIT, isAccountUid } from '#shared/utils/account-lookup'
import { readSpace, userUuids, writeSpace, type SpaceSettings } from '../../utils/spaces'
import { SPACE_TRUST_LEVELS, type KbSpaceReadAccess, type KbSpaceTrust } from '#shared/utils/kb-spaces'

/**
 * Writes a space's roster, description and policy settings.
 *
 *   PATCH /api/spaces/<slug>  { managers?: [user, …], members?: [user, …],
 *                               viewers?: [user, …], description?: string,
 *                               readAccess?: 'members_only' | 'all_users',
 *                               moderation?: boolean, agentReview?: boolean,
 *                               trust?: 'highest' | … | 'lowest' }
 *      →  the space as it now stands (same shape as the GET), or null when
 *         the write took the session's own read access
 *
 * A roster `user` is a UUID, or a uid for an account picked from the user
 * lookup, which answers no UUID. The roster lists are sent whole — the members
 * form always holds the full roster — while the settings dialog sends the
 * fields it edits. Drupal's
 * term update access decides whether the write lands (403 otherwise, forwarded
 * as-is).
 */
interface SpaceBody {
  managers?: unknown
  members?: unknown
  viewers?: unknown
  description?: unknown
  readAccess?: unknown
  moderation?: unknown
  agentReview?: unknown
  trust?: unknown
}

const READ_ACCESS: KbSpaceReadAccess[] = ['members_only', 'all_users']

/**
 * Whether a value is a roster ref: a UUID or an account uid.
 */
function isRosterRef(ref: unknown): ref is string | number {
  if (typeof ref === 'string') {
    return ref !== ''
  }
  return typeof ref === 'number' && isAccountUid(ref)
}

/** A roster list as sent: UUIDs and uids. */
function userRefs(value: unknown, field: string): Array<string | number> | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(isRosterRef)) {
    throw createError({
      statusCode: 400,
      statusMessage: `${field} must be an array of user UUIDs or uids`,
    })
  }
  return [...new Set(value)]
}

/** The uids of the roster lists; 400 for more uids than one lookup answers. */
function rosterUids(lists: Array<Array<string | number> | undefined>): number[] {
  const refs = lists.flatMap(list => list ?? [])
  const uids = [...new Set(refs.filter(ref => typeof ref === 'number'))]
  if (uids.length > ACCOUNT_LOOKUP_LIMIT) {
    throw createError({
      statusCode: 400,
      statusMessage: `At most ${ACCOUNT_LOOKUP_LIMIT} users may be added by uid at once`,
    })
  }
  return uids
}

/** The roster lists with every uid replaced by its account's UUID; 400 for an unknown uid. */
async function rosterUuids(
  event: H3Event,
  lists: Array<Array<string | number> | undefined>,
  uids: number[],
): Promise<Array<string[] | undefined>> {
  const uuids = await userUuids(event, uids)
  return lists.map(list => list?.map((ref) => {
    if (typeof ref === 'string') {
      return ref
    }
    const uuid = uuids.get(ref)
    if (!uuid) {
      throw createError({ statusCode: 400, statusMessage: `Unknown user ${ref}` })
    }
    return uuid
  }))
}

function description(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'description must be a string' })
  }
  return value.trim()
}

function readAccess(value: unknown): KbSpaceReadAccess | undefined {
  if (value === undefined) return undefined
  if (!READ_ACCESS.includes(value as KbSpaceReadAccess)) {
    throw createError({ statusCode: 400, statusMessage: `readAccess must be one of ${READ_ACCESS.join(', ')}` })
  }
  return value as KbSpaceReadAccess
}

/** The trust level as sent; 400 for a level that does not exist. */
function trust(value: unknown): KbSpaceTrust | undefined {
  if (value === undefined) return undefined
  if (!SPACE_TRUST_LEVELS.includes(value as KbSpaceTrust)) {
    throw createError({ statusCode: 400, statusMessage: `trust must be one of ${SPACE_TRUST_LEVELS.join(', ')}` })
  }
  return value as KbSpaceTrust
}

function flag(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: `${field} must be a boolean` })
  }
  return value
}

export default defineEventHandler(async (event) => {
  const slug = String(getRouterParam(event, 'space') ?? '')
  const body = await readBody<SpaceBody>(event)
  const roster = [
    userRefs(body?.managers, 'managers'),
    userRefs(body?.members, 'members'),
    userRefs(body?.viewers, 'viewers'),
  ]
  const uids = rosterUids(roster)
  const fields = {
    description: description(body?.description),
    readAccess: readAccess(body?.readAccess),
    moderation: flag(body?.moderation, 'moderation'),
    agentReview: flag(body?.agentReview, 'agentReview'),
    trust: trust(body?.trust),
  }
  const sent = [...roster, ...Object.values(fields)]
  if (sent.every(value => value === undefined)) {
    throw createError({ statusCode: 400, statusMessage: 'Nothing to change' })
  }

  const space = await readSpace(event, slug)
  if (!space) throw createError({ statusCode: 404, statusMessage: 'Space not found' })

  const [managers, members, viewers] = await rosterUuids(event, roster, uids)
  const settings: SpaceSettings = { managers, members, viewers, ...fields }
  return writeSpace(event, space, settings)
})
