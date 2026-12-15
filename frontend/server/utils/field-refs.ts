import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import type { EntityRef, FieldSpec, FieldValue, FieldValues } from '#shared/entity-fields'
import { drupalFetchWithAuth } from './drupal'

/** The entities of the field's targets with this label that the writer may see. */
export type RefsByLabel = (spec: FieldSpec, label: string) => Promise<EntityRef[]>

interface UuidCollection {
  data?: { id: string, attributes?: Record<string, unknown> }[]
}

/** The terms of the field's vocabularies named `label`. */
async function termsByLabel(auth: Record<string, string>, spec: FieldSpec, label: string): Promise<EntityRef[]> {
  const found: EntityRef[] = []
  for (const bundle of spec.bundles ?? []) {
    const params = new DrupalJsonApiParams()
      .addFilter('name', label)
      .addFields(`taxonomy_term--${bundle}`, ['name'])
      .addPageLimit(2)
    const page = await drupalFetchWithAuth<UuidCollection>(auth, `/jsonapi/taxonomy_term/${bundle}?${params.getQueryString({ encodeValuesOnly: true })}`)
    for (const item of page.data ?? []) {
      found.push({ id: item.id, label: String(item.attributes?.name ?? label) })
    }
  }
  return found
}

/** The accounts named `label` the writer may see: the site's account lookup, exact match, case ignored. */
async function usersByLabel(auth: Record<string, string>, label: string): Promise<EntityRef[]> {
  const query = new URLSearchParams({ q: label })
  const hits = await drupalFetchWithAuth<{ users?: { uuid: string, name: string }[] }>(
    auth,
    `/openkb/users?${query}`,
    { headers: { Accept: 'application/json' } },
  )
  const wanted = label.toLowerCase()
  return (hits.users ?? [])
    .filter(user => user.name.toLowerCase() === wanted)
    .map(user => ({ id: user.uuid, label: user.name }))
}

/** {@link RefsByLabel} under `auth`. */
export function drupalRefsByLabel(auth: Record<string, string>): RefsByLabel {
  return async (spec, label) => {
    if (spec.entityType === 'user') return usersByLabel(auth, label)
    if (spec.entityType === 'taxonomy_term') return termsByLabel(auth, spec, label)
    return []
  }
}

/**
 * Resolves the references given by label (a string) to `{id, label}`.
 *
 * - One match: taken.
 * - None, or more than one: a per-field message; nothing is written.
 */
export async function resolveRefLabels(
  specs: FieldSpec[],
  values: FieldValues,
  byLabel: RefsByLabel,
): Promise<{ values: FieldValues, errors: Record<string, string[]> }> {
  const resolved: FieldValues = { ...values }
  const errors: Record<string, string[]> = {}
  for (const spec of specs) {
    const value = values[spec.key]
    if (!spec.reference || value === undefined || value === null) continue
    const items = Array.isArray(value) ? value : [value]
    const refs: EntityRef[] = []
    for (const item of items) {
      if (typeof item !== 'string') {
        refs.push(item as EntityRef)
        continue
      }
      const matches = await byLabel(spec, item)
      if (matches.length === 1) {
        refs.push(matches[0]!)
        continue
      }
      const problem = matches.length === 0 ? 'Nothing you may see is named' : 'More than one entity is named'
      ;(errors[spec.key] ??= []).push(`${problem} "${item}". Give its id: {"id": "<uuid>"}.`)
    }
    resolved[spec.key] = (Array.isArray(value) ? refs : refs[0] ?? null) as FieldValue
  }
  return { values: resolved, errors }
}
