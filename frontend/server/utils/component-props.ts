import { parseComark } from '#shared/utils/comark-tree'
import type { ComarkNode } from '#shared/utils/comark-tree'
import { comarkComponentDeclarations, componentPropErrors, labelOfComarkName } from '#shared/utils/comark-components'
import { isUserRefsSchema, parseUserRefs } from '#shared/utils/comark-prop-types'
import { ACCOUNT_LOOKUP_LIMIT } from '#shared/utils/account-lookup'

/** Looks up site users by uid; an unknown uid is missing from the result. */
export type FindUsersByUid = (uids: number[]) => Promise<Array<{ uid: number }>>

/** What the user check of component props asks the site. */
export interface UserRefLookup {
  /** The site users with these uids. */
  findUsers: FindUsersByUid
  /** The page's markdown as stored; empty for a new page. */
  storedMarkdown: () => Promise<string>
}

/** One component's props as the markdown writes them. */
interface WrittenComponent {
  tag: string
  props: Record<string, unknown>
}

/** The uid lists of one component, by prop name. */
type PropUsers = Array<[string, number[]]>

/**
 * Why the markdown's component props are refused, one message per component;
 * empty when none is.
 *
 * - Each value is checked against its schema.
 * - Each uid the page does not already store must be a site user `findUsers`
 *   sees.
 */
export async function componentPropErrorsOfMarkdown(markdown: string, lookup: UserRefLookup): Promise<string[]> {
  if (!/:[a-z]/.test(markdown)) {
    return []
  }
  const components = collectComponents(await parseComark(markdown))
  const errorsOf = components.map(component => schemaErrorsOfComponent(component))
  const usersOf = components.map((component, i) => {
    if (errorsOf[i]!.length > 0) {
      return []
    }
    return userRefsOfComponent(component)
  })
  const written = usersOf.flat().flatMap(([, users]) => users)
  if (written.length === 0) {
    return labelledErrors(components, errorsOf)
  }
  const stored = new Set(await userRefsOfMarkdown(await lookup.storedMarkdown()))
  const newUids = new Set(written.filter(uid => !stored.has(uid)))
  if (newUids.size > ACCOUNT_LOOKUP_LIMIT) {
    const tooMany = `more than ${ACCOUNT_LOOKUP_LIMIT} users that the page does not name yet`
    const withTooMany = errorsOf.map((errors, i) => {
      if (!namesNewUser(usersOf[i]!, stored)) {
        return errors
      }
      return [...errors, tooMany]
    })
    return labelledErrors(components, withTooMany)
  }
  const found = new Set<number>()
  if (newUids.size > 0) {
    for (const user of await lookup.findUsers([...newUids])) {
      found.add(user.uid)
    }
  }
  const userErrorsOf = usersOf.map(propUsers => userRefErrors(propUsers, stored, found))
  return labelledErrors(components, errorsOf.map((errors, i) => [...errors, ...userErrorsOf[i]!]))
}

/** The uids the components of the markdown name. */
export async function userRefsOfMarkdown(markdown: string): Promise<number[]> {
  if (!/:[a-z]/.test(markdown)) {
    return []
  }
  return collectComponents(await parseComark(markdown))
    .flatMap(component => userRefsOfComponent(component))
    .flatMap(([, users]) => users)
}

/** Each declared component of the tree, in document order. */
function collectComponents(nodes: ComarkNode[]): WrittenComponent[] {
  const out: WrittenComponent[] = []
  for (const node of nodes) {
    if (typeof node === 'string') {
      continue
    }
    const [tag, props, ...children] = node
    if (comarkComponentDeclarations[tag]) {
      out.push({ tag, props: props ?? {} })
    }
    out.push(...collectComponents(children))
  }
  return out
}

/** The user lists of a component's props, by prop name. */
function userRefsOfComponent(component: WrittenComponent): PropUsers {
  const declaration = comarkComponentDeclarations[component.tag]!
  return Object.entries(declaration.props)
    .filter(([name, prop]) => isUserRefsSchema(prop.schema) && typeof component.props[name] === 'string')
    .map(([name]) => [name, parseUserRefs(String(component.props[name]))])
}

/** What the component's schemas refuse in its props. */
function schemaErrorsOfComponent(component: WrittenComponent): string[] {
  const declaration = comarkComponentDeclarations[component.tag]!
  return componentPropErrors(declaration, component.props)
}

/** Whether any of the props names a uid the page does not store yet. */
function namesNewUser(propUsers: PropUsers, stored: Set<number>): boolean {
  return propUsers.some(([, uids]) => uids.some(uid => !stored.has(uid)))
}

/**
 * One message per prop that names, outside the stored uids, a uid `findUsers`
 * did not answer.
 *
 * - A missing and an invisible account read the same: the message tells no
 *   one whether a uid exists.
 */
function userRefErrors(propUsers: PropUsers, stored: Set<number>, found: Set<number>): string[] {
  return propUsers.flatMap(([name, uids]) => {
    const refused = uids.filter(uid => !stored.has(uid) && !found.has(uid))
    if (refused.length === 0) {
      return []
    }
    return [`${name} names no site user as ${refused.join(', ')}`]
  })
}

/** The non-empty error lists, each prefixed with its component's label. */
function labelledErrors(components: WrittenComponent[], errorsOf: string[][]): string[] {
  return components.flatMap((component, i) => {
    const errors = errorsOf[i]!
    if (errors.length === 0) {
      return []
    }
    return [`${labelOfComarkName(component.tag)}: ${errors.join('; ')}`]
  })
}
