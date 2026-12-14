import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import { mapCeFieldValues, type EntityRef, type FieldSpec, type FieldValue, type FieldValues } from '#shared/entity-fields'
import { asCollabServer } from './collab-identity'
import { drupalFetchWithAuth, fetchCeWorkingCopy } from './drupal'

/**
 * What a write may give a reference field as, beside `{id, label}`:
 *
 * - a label, as the Markdown export writes it (`tags: [How-to]`, an owner's name);
 * - nothing, for a reference the writer may not see: its read leaves it out.
 *
 * Both are looked up under the writer's own carrier.
 */
export interface RefLookup {
  /** The page's working copy as the writer's own read has it: what it may see. */
  readValues: (nid: number, specs: FieldSpec[]) => Promise<FieldValues>
  /** The entities of the field's targets with this label that the writer may see. */
  byLabel: (spec: FieldSpec, label: string) => Promise<EntityRef[]>
}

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

/**
 * The account named `label`: the site's account lookup, exact match, case ignored.
 *
 * - Who the writer may see: the lookup under the writer's own `auth`.
 * - The uuid: read as the collab server; JSON:API shows an agent only its own account.
 */
async function usersByLabel(auth: Record<string, string>, label: string): Promise<EntityRef[]> {
  const query = new URLSearchParams({ q: label })
  const hits = await drupalFetchWithAuth<{ users?: { uid: number, name: string }[] }>(
    auth,
    `/openkb/users?${query}`,
    { headers: { Accept: 'application/json' } },
  )
  const wanted = label.toLowerCase()
  const exact = (hits.users ?? []).filter(user => user.name.toLowerCase() === wanted)
  if (exact.length === 0) return []
  const params = new DrupalJsonApiParams()
    .addFilter('drupal_internal__uid', exact.map(hit => String(hit.uid)), 'IN')
    .addFields('user--user', ['drupal_internal__uid'])
  const page = await asCollabServer(collab => drupalFetchWithAuth<UuidCollection>(
    collab,
    `/jsonapi/user/user?${params.getQueryString({ encodeValuesOnly: true })}`,
  ))
  const found: EntityRef[] = []
  for (const hit of exact) {
    const uuid = page.data?.find(user => user.attributes?.drupal_internal__uid === hit.uid)?.id
    if (uuid) found.push({ id: uuid, label: hit.name })
  }
  return found
}

/** {@link RefLookup} under `auth`. */
export function drupalRefLookup(auth: Record<string, string>): RefLookup {
  return {
    async readValues(nid, specs) {
      return mapCeFieldValues(specs, (await fetchCeWorkingCopy(auth, nid)).props)
    },
    async byLabel(spec, label) {
      if (spec.entityType === 'user') return usersByLabel(auth, label)
      if (spec.entityType === 'taxonomy_term') return termsByLabel(auth, spec, label)
      return []
    },
  }
}

/** A reference item given by its label: a string, or `{label}` without an id. */
function labelOfRefItem(item: unknown): string | null {
  if (typeof item === 'string') return item
  if (typeof item !== 'object' || item === null) return null
  const { id, label } = item as Partial<EntityRef>
  return !id && typeof label === 'string' ? label : null
}

/**
 * Resolves the references given by label to `{id, label}`.
 *
 * - One match: taken.
 * - None, or more than one: a per-field message; nothing is written.
 */
export async function resolveRefLabels(
  specs: FieldSpec[],
  values: FieldValues,
  lookup: RefLookup,
): Promise<{ values: FieldValues, errors: Record<string, string[]> }> {
  const resolved: FieldValues = { ...values }
  const errors: Record<string, string[]> = {}
  for (const spec of specs) {
    const value = values[spec.key]
    if (!spec.reference || value === undefined || value === null) continue
    const items = Array.isArray(value) ? value : [value]
    const refs: EntityRef[] = []
    for (const item of items) {
      const label = labelOfRefItem(item)
      if (label === null) {
        refs.push(item as EntityRef)
        continue
      }
      const matches = await lookup.byLabel(spec, label)
      if (matches.length === 1) {
        refs.push(matches[0]!)
        continue
      }
      const problem = matches.length === 0 ? 'Nothing you may see is named' : 'More than one entity is named'
      ;(errors[spec.key] ??= []).push(`${problem} "${label}". Give its id: {"id": "<uuid>"}.`)
    }
    resolved[spec.key] = (Array.isArray(value) ? refs : refs[0] ?? null) as FieldValue
  }
  return { values: resolved, errors }
}

/** A reference value as a list. */
function refsOfValue(value: FieldValue | undefined): EntityRef[] {
  if (value === null || value === undefined) return []
  return (Array.isArray(value) ? value : [value]) as EntityRef[]
}

/**
 * The written values with the references the writer may not see kept.
 *
 * - Hidden: a reference `current` holds that was saved (`baseline`) and that
 *   the writer's own read of the saved page (`read`) leaves out. Writing a
 *   read back would clear it.
 * - A reference not saved yet is in the live read, so a write may remove it.
 * - A single-value field written empty keeps its hidden reference; written
 *   with a reference, it takes that one.
 * - A multi-value field keeps its hidden references in their place.
 * - Synchronous, so `current` can be read in the transaction that writes.
 */
export function keepHiddenRefs(
  specs: FieldSpec[],
  values: FieldValues,
  current: FieldValues,
  baseline: FieldValues,
  read: FieldValues,
): FieldValues {
  const kept: FieldValues = { ...values }
  for (const spec of specs) {
    if (!spec.reference || !(spec.key in values)) continue
    const written = refsOfValue(values[spec.key])
    const writtenIds = new Set(written.map(ref => ref.id))
    const savedIds = new Set(refsOfValue(baseline[spec.key]).map(ref => ref.id))
    const seenIds = new Set(refsOfValue(read[spec.key]).map(ref => ref.id))
    const hidden = refsOfValue(current[spec.key])
      .filter(ref => savedIds.has(ref.id) && !writtenIds.has(ref.id) && !seenIds.has(ref.id))
    if (hidden.length === 0) continue
    if (!spec.multiple) {
      kept[spec.key] = written[0] ?? hidden[0]!
      continue
    }
    const hiddenIds = new Set(hidden.map(ref => ref.id))
    const inPlace = refsOfValue(current[spec.key]).filter(ref => hiddenIds.has(ref.id) || writtenIds.has(ref.id))
    const added = written.filter(ref => !inPlace.some(item => item.id === ref.id))
    kept[spec.key] = [...inPlace.map(ref => written.find(item => item.id === ref.id) ?? ref), ...added]
  }
  return kept
}
