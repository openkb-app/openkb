/**
 * The typed string props of comark components: a prop typed with one of
 * these types carries its JSON Schema (Portable Schema dialect) in its
 * declaration. The editor picks the prop's control from the schema; the
 * server and the markdown reader check values with {@link checkPropValue}.
 *
 * The types are branded strings, so vue-component-meta keeps their names.
 */

import { parseDate } from '@internationalized/date'

/** A calendar date, ISO `YYYY-MM-DD` (`portable:date`). */
export type IsoDate = string & { readonly __comarkType?: 'IsoDate' }

/** Site users by uid, comma separated: `12, 15`. The names are looked up when the page is read. */
export type UserRefs = string & { readonly __comarkType?: 'UserRefs' }

/** A JSON Schema of the subset the local check knows. */
export interface ComarkPropSchema {
  'type'?: 'string'
  '$ref'?: string
  'format'?: string
  'pattern'?: string
  'portable-check'?: Record<string, Record<string, unknown>>
  [keyword: string]: unknown
}

/** The Portable Schema type of an ISO date. */
export const DATE_SCHEMA_REF = 'portable:date'

/** The named check of a user reference: each uid is a site user (checked by `server/utils/component-props.ts`). */
export const USER_REF_CHECK = 'openkb:UserRef'

/** The `portable-check` names this site implements; any other name is an error. */
export const KNOWN_PROP_CHECKS: readonly string[] = [USER_REF_CHECK]

/** A uid, without a leading zero. */
const UID = '[1-9]\\d*'

/**
 * The old form `Name (uid)`, read wherever a uid is. Remove after 1.0.
 *
 * - A name has no comma or parenthesis and no space at either end.
 * - Every writer emits the uid only ({@link formatUserRefs}).
 */
const LEGACY_USER_REF = `[^\\s,()](?:[^,()]*[^\\s,()])? \\((${UID})\\)`

/** One user reference: the uid, captured. The old form first, so a numeric name is not read as a uid. */
const USER_REF = `(?:${LEGACY_USER_REF}|(${UID}))`

/** A list of user references, separated by a comma and a space. */
const USER_REFS_PATTERN = `^${USER_REF}(?:, ${USER_REF})*$`

/** An ISO date's year range, 1900 to 2999: a half-typed year is not a date the site stores. */
const DATE_YEAR_PATTERN = '^(19|2\\d)\\d\\d-'

/** The schema of each branded type, by type name. */
export const comarkPropTypeSchemas: Record<string, ComarkPropSchema> = {
  IsoDate: { $ref: DATE_SCHEMA_REF, pattern: DATE_YEAR_PATTERN },
  UserRefs: {
    'type': 'string',
    'pattern': USER_REFS_PATTERN,
    'portable-check': { [USER_REF_CHECK]: {} },
  },
}

/** The text a read view shows for a uid it cannot name: deleted, or hidden from the reader. */
export const UNKNOWN_USER_NAME = 'Unknown user'

/** Users' names by uid, as the read tree carries them on a component (`userNames`). */
export type UserNames = Record<string, string>

/** Whether the schema is an ISO date. */
export function isDateSchema(schema: ComarkPropSchema | undefined): boolean {
  return schema?.$ref === DATE_SCHEMA_REF || schema?.format === 'date'
}

/** Whether the schema is a list of user references. */
export function isUserRefsSchema(schema: ComarkPropSchema | undefined): boolean {
  return Boolean(schema?.['portable-check']?.[USER_REF_CHECK])
}

/** Whether a string is a real calendar date as ISO `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  try {
    parseDate(value)
    return true
  }
  catch {
    return false
  }
}

/** The uids of a stored value; none when the value is not a list of user references. */
export function parseUserRefs(value: string | null | undefined): number[] {
  const text = String(value ?? '')
  if (!new RegExp(USER_REFS_PATTERN, 'u').test(text)) {
    return []
  }
  return [...text.matchAll(new RegExp(USER_REF, 'gu'))].map(match => Number(match[1] ?? match[2]))
}

/** The stored value of a list of users. */
export function formatUserRefs(uids: readonly number[]): string {
  return uids.join(', ')
}

/** The stored value in the form writers emit; a value that is no list of user references stays as it is. */
export function canonicalUserRefs(value: string): string {
  const uids = parseUserRefs(value)
  return uids.length > 0 ? formatUserRefs(uids) : value
}

/** The names of a stored value's users, in order; a uid `names` lacks reads as {@link UNKNOWN_USER_NAME}. */
export function userRefNames(value: string | null | undefined, names: UserNames | undefined): string[] {
  return parseUserRefs(value).map(uid => names?.[uid] ?? UNKNOWN_USER_NAME)
}

/** The `portable-check` names of a schema this site does not implement. */
export function unknownPropChecks(schema: ComarkPropSchema): string[] {
  return Object.keys(schema['portable-check'] ?? {}).filter(name => !KNOWN_PROP_CHECKS.includes(name))
}

/**
 * Why a value does not match the schema, or `null` when it does. Checks
 * `type`, `pattern`, `format: date`, `$ref: portable:date` and the names of
 * the `portable-check`s. Whether a user reference's uid exists needs the
 * site: `server/utils/component-props.ts` and the editor's owner field check that.
 */
export function checkPropValue(schema: ComarkPropSchema, value: unknown): string | null {
  const unknownChecks = unknownPropChecks(schema)
  if (unknownChecks.length > 0) {
    return `has an unknown portable-check ${unknownChecks.join(', ')}`
  }
  if (typeof value !== 'string') {
    return 'is not a string'
  }
  if (isDateSchema(schema) && !isIsoDate(value)) {
    return 'is not a date as YYYY-MM-DD'
  }
  if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) {
    return patternMessage(schema)
  }
  if (isUserRefsSchema(schema)) {
    const uids = parseUserRefs(value)
    if (new Set(uids).size < uids.length) {
      return 'names a user twice'
    }
  }
  return null
}

/** Why a value fails the schema's pattern, in the words of its type. */
function patternMessage(schema: ComarkPropSchema): string {
  if (isUserRefsSchema(schema)) {
    return 'is not a list of uids as "7, 12"'
  }
  if (schema.pattern === DATE_YEAR_PATTERN) {
    return 'is not a date between 1900 and 2999'
  }
  return `does not match ${schema.pattern}`
}

/** The words a prop value stands for in the search index: a user list by the names `names` knows. */
export function indexedTextOfPropValue(schema: ComarkPropSchema | undefined, value: unknown, names?: UserNames): string {
  if (isUserRefsSchema(schema)) {
    return parseUserRefs(String(value)).flatMap(uid => names?.[uid] ?? []).join(' ')
  }
  return String(value)
}
