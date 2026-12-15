import { describe, it, expect } from 'vitest'
import type { FieldSpec } from '#shared/entity-fields'
import { resolveRefLabels, type RefsByLabel } from './field-refs'

const TAGS: FieldSpec = { key: 'tags', name: 'field_kb_tags', multiple: true, reference: true, entityType: 'taxonomy_term', bundles: ['kb_tags'] }
const OWNER: FieldSpec = { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true, entityType: 'user', bundles: [] }
const SPECS = [TAGS, OWNER]

const A = { id: 'a', label: 'A' }
const B = { id: 'b', label: 'B' }

const BY_LABEL: RefsByLabel = async (_spec, label) => {
  if (label === 'B') return [B]
  if (label === 'Twice') return [A, B]
  return []
}

describe('resolveRefLabels', () => {
  it('takes a label and an {id, label} alike', async () => {
    const resolved = await resolveRefLabels(SPECS, { tags: ['B', A] as never, owner: 'B' as never }, BY_LABEL)
    expect(resolved).toEqual({ values: { tags: [B, A], owner: B }, errors: {} })
  })

  it('refuses a label that names nothing, or more than one', async () => {
    const resolved = await resolveRefLabels(SPECS, { tags: ['Nope', 'Twice'] as never }, BY_LABEL)
    expect(resolved.errors.tags).toEqual([
      'Nothing you may see is named "Nope". Give its id: {"id": "<uuid>"}.',
      'More than one entity is named "Twice". Give its id: {"id": "<uuid>"}.',
    ])
  })
})
