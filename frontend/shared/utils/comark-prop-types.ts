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

/** Site users, each as `Name (uid)`, comma separated: `Avery Quinn (12), Sam Lee (15)`. */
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

/** A user's name in a reference: no comma or parenthesis, no space at either end. */
const USER_NAME = '[^\\s,()](?:[^,()]*[^\\s,()])?'

/** One user reference: the name, a space, the uid in parentheses, without a leading zero. */
const USER_REF = `(${USER_NAME}) \\(([1-9]\\d*)\\)`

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

/** One site user as a prop stores them. */
export interface UserRef {
  uid: number
  name: string
}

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

/** The users of a stored value; none when the value is not a list of user references. */
export function parseUserRefs(value: string | null | undefined): UserRef[] {
  const text = String(value ?? '')
  if (!new RegExp(USER_REFS_PATTERN, 'u').test(text)) {
    return []
  }
  return [...text.matchAll(new RegExp(USER_REF, 'gu'))].map(match => ({ name: match[1]!, uid: Number(match[2]) }))
}

/** The stored value of a list of users; commas and parentheses in a name are dropped. */
export function formatUserRefs(users: readonly UserRef[]): string {
  return users.map(user => `${user.name.replace(/[,()]/g, '').trim()} (${user.uid})`).join(', ')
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
    const uids = parseUserRefs(value).map(user => user.uid)
    if (new Set(uids).size < uids.length) {
      return 'names a user twice'
    }
  }
  return null
}

/** Why a value fails the schema's pattern, in the words of its type. */
function patternMessage(schema: ComarkPropSchema): string {
  if (isUserRefsSchema(schema)) {
    return 'is not a list of users as "Name (uid), Name (uid)"'
  }
  if (schema.pattern === DATE_YEAR_PATTERN) {
    return 'is not a date between 1900 and 2999'
  }
  return `does not match ${schema.pattern}`
}

/** The words a prop value stands for in the search index: a user list by its names. */
export function indexedTextOfPropValue(schema: ComarkPropSchema | undefined, value: unknown): string {
  if (isUserRefsSchema(schema)) {
    return parseUserRefs(String(value)).map(user => user.name).join(' ')
  }
  return String(value)
}
