import { defineEventHandler } from 'h3'
import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import { drupalFetch, publicDrupalBaseUrl, siteInfo } from '../utils/drupal'
import { resolveActor } from '../utils/actor'
import { BACKEND_PERMISSION, PROFILE_PERMISSION, UPDATE_STATUS_PERMISSION } from '#shared/utils/user'
import { PAGE_CREATE_PERMISSION, SPACE_TRUST_PERMISSION, USER_INVITE_PERMISSION } from '#shared/utils/kb-spaces'
import { canCreateSpace } from '../utils/spaces'

/**
 * GET /api/me  →  the session's server-derived identity, resolved from the
 * Drupal session cookie ({@link OkbUser}).
 *
 * The acting identity ({@link resolveActor}) names the uid, then the user
 * resource supplies the name and the `user_picture` file. Anonymous — no
 * carrier, or one Drupal does not honor — answers nulls with 200 and never
 * reaches JSON:API, which is closed to it; only a broken backend is an error.
 *
 * `isAdmin`, `canCreateSpace`, `canCreatePage`, `canInvite`, `canSetSpaceTrust`,
 * `canViewUpdates` and `canViewProfiles` ride along because the chrome needs
 * them before it draws, and this payload already loads once per page. The
 * permission flags come off the permissions Drupal reports for the session
 * ({@link siteInfo}) — one JSON read, no page rendered; Drupal still
 * decides every access behind them.
 * `canCreatePage` is the site-wide half only: which spaces a page may be
 * created in is `canWrite` on `/api/spaces`. `canInvite` likewise: the space
 * must be one the session manages (`canManage`).
 *
 * `languages` and `defaultLanguage` are the site languages, off the same site
 * info read; anonymous sessions get them too, as the sign-in pages offer them.
 *
 * `canChat` is whether the AI assistant can act for the account. Drupal issues
 * an administrator no agent token: user 1, or an account with an administrator
 * role, which the user resource includes for the accounts that hold one.
 *
 * `uuid` and `langcode` are what the app needs to keep the account's
 * `preferred_langcode` on the UI language (`useAccountLanguage`).
 */

interface JsonApiUsers {
  data?: Array<{
    id?: string
    attributes?: {
      name?: string
      display_name?: string
      preferred_langcode?: string | null
    }
  }>
  included?: Array<{ type: string, attributes?: { uri?: { url?: string }, is_admin?: boolean } }>
}

/** The included `user_picture` file, absolutised onto the backend origin. */
function pictureUrl(user: JsonApiUsers): string | null {
  const url = user.included?.find(file => file.type === 'file--file')?.attributes?.uri?.url
  if (!url) return null
  return url.startsWith('/') ? `${publicDrupalBaseUrl()}${url}` : url
}

/** Whether the account is one Drupal treats as an administrator. */
function isAdministratorAccount(uid: number, user: JsonApiUsers): boolean {
  return uid === 1
    || !!user.included?.some(role => role.type === 'user_role--user_role' && role.attributes?.is_admin === true)
}

export default defineEventHandler(async (event) => {
  const { uid } = await resolveActor(event)
  if (uid == null) {
    const { languages } = await siteInfo(event)
    return {
      ...languages,
      name: null,
      uid: null,
      picture: null,
      isAdmin: false,
      canCreateSpace: false,
      canCreatePage: false,
      canInvite: false,
      canSetSpaceTrust: false,
      canChat: false,
      canViewUpdates: false,
      canViewProfiles: false,
      uuid: null,
      langcode: null,
    }
  }

  const params = new DrupalJsonApiParams()
    .addFilter('drupal_internal__uid', String(uid))
    .addFields('user--user', ['name', 'display_name', 'preferred_langcode', 'user_picture', 'roles'])
    .addFields('file--file', ['uri'])
    .addFields('user_role--user_role', ['is_admin'])
    .addInclude(['user_picture', 'roles'])
  const userPath = `/jsonapi/user/user?${params.getQueryString({ encodeValuesOnly: true })}`
  const [user, { permissions, languages }, mayCreateSpace] = await Promise.all([
    drupalFetch<JsonApiUsers>(event, userPath),
    siteInfo(event),
    canCreateSpace(event),
  ])
  const account = user.data?.[0]
  const attrs = account?.attributes
  return {
    ...languages,
    // Same precedence as Drupal's own getDisplayName() exposure elsewhere
    // (CE-API current_user, the @-mention search).
    name: attrs?.display_name ?? attrs?.name ?? null,
    uid,
    picture: pictureUrl(user),
    isAdmin: permissions[BACKEND_PERMISSION] === true,
    canCreateSpace: mayCreateSpace,
    canCreatePage: permissions[PAGE_CREATE_PERMISSION] === true,
    canInvite: permissions[USER_INVITE_PERMISSION] === true,
    canSetSpaceTrust: permissions[SPACE_TRUST_PERMISSION] === true,
    canChat: !isAdministratorAccount(uid, user),
    canViewUpdates: permissions[UPDATE_STATUS_PERMISSION] === true,
    canViewProfiles: permissions[PROFILE_PERMISSION] === true,
    uuid: account?.id ?? null,
    langcode: attrs?.preferred_langcode || null,
  }
})
