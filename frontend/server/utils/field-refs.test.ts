import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FieldSpec } from '#shared/entity-fields'
import { drupalRefLookup, keepHiddenRefs, resolveRefLabels, type RefLookup } from './field-refs'

const drupalFetchWithAuth = vi.fn()

vi.mock('./drupal', () => ({
  drupalFetchWithAuth: (...a: unknown[]) => drupalFetchWithAuth(...a),
  fetchCeWorkingCopy: vi.fn(),
}))
vi.mock('./collab-identity', () => ({
  asCollabServer: (run: (auth: Record<string, string>) => Promise<unknown>) => run({ Authorization: 'Bearer collab' }),
}))

const TAGS: FieldSpec = { key: 'tags', name: 'field_kb_tags', multiple: true, reference: true, entityType: 'taxonomy_term', bundles: ['kb_tags'] }
const OWNER: FieldSpec = { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true, entityType: 'user', bundles: [] }
const SPECS = [TAGS, OWNER]

const A = { id: 'a', label: 'A' }
const HIDDEN = { id: 'hidden', label: 'Hidden' }
const B = { id: 'b', label: 'B' }

const LOOKUP: RefLookup = {
  readValues: async () => ({}),
  byLabel: async (_spec, label) => {
    if (label === 'B') return [B]
    if (label === 'Twice') return [A, B]
    return []
  },
}

describe('keepHiddenRefs', () => {
  it('keeps a hidden reference of a multi-value field in its place', () => {
    const kept = keepHiddenRefs(SPECS, { tags: [A, B] }, { tags: [HIDDEN, A] }, { tags: [HIDDEN, A] }, { tags: [A] })
    expect(kept.tags).toEqual([HIDDEN, A, B])
  })

  it('drops a visible reference the write left out', () => {
    const kept = keepHiddenRefs(SPECS, { tags: [] }, { tags: [A] }, { tags: [A] }, { tags: [A] })
    expect(kept.tags).toEqual([])
  })

  it('keeps a hidden owner written back empty, and takes a new one over it', () => {
    expect(keepHiddenRefs(SPECS, { owner: null }, { owner: HIDDEN }, { owner: HIDDEN }, { owner: null }).owner).toEqual(HIDDEN)
    const kept = keepHiddenRefs(SPECS, { owner: B }, { owner: HIDDEN }, { owner: HIDDEN }, { owner: null })
    expect(kept.owner).toEqual(B)
  })

  it('clears a visible owner written back empty', () => {
    const kept = keepHiddenRefs(SPECS, { owner: null }, { owner: A }, { owner: A }, { owner: A })
    expect(kept.owner).toBeNull()
  })

  it('removes a reference not saved yet, which the writer\'s read has not seen', () => {
    const kept = keepHiddenRefs(SPECS, { tags: [A] }, { tags: [A, B] }, { tags: [] }, { tags: [] })
    expect(kept.tags).toEqual([A])
  })

  it('leaves a field the write does not name alone', () => {
    const kept = keepHiddenRefs(SPECS, { description: 'x' } as never, { owner: HIDDEN }, { owner: HIDDEN }, {})
    expect(kept).toEqual({ description: 'x' })
  })
})

describe('resolveRefLabels', () => {
  it('takes a label, a {label} and an {id, label} alike', async () => {
    const resolved = await resolveRefLabels(SPECS, { tags: ['B', { label: 'B' }, A] as never, owner: 'B' as never }, LOOKUP)
    expect(resolved).toEqual({ values: { tags: [B, B, A], owner: B }, errors: {} })
  })

  it('refuses a label that names nothing, or more than one', async () => {
    const resolved = await resolveRefLabels(SPECS, { tags: ['Nope', 'Twice'] as never }, LOOKUP)
    expect(resolved.errors.tags).toEqual([
      'Nothing you may see is named "Nope". Give its id: {"id": "<uuid>"}.',
      'More than one entity is named "Twice". Give its id: {"id": "<uuid>"}.',
    ])
  })
})

describe('drupalRefLookup: users by label', () => {
  const AGENT = { Authorization: 'Bearer agent' }

  beforeEach(() => {
    drupalFetchWithAuth.mockReset().mockImplementation(async (auth: Record<string, string>, path: string) => {
      if (path.startsWith('/openkb/users')) {
        return { users: [{ uid: 2, name: 'editor2' }, { uid: 7, name: 'editor22' }] }
      }
      // JSON:API shows the agent only its own account.
      if (auth.Authorization !== 'Bearer collab') return { data: [] }
      return { data: [{ id: 'uuid-2', attributes: { drupal_internal__uid: 2 } }] }
    })
  })

  it('resolves a user the account lookup shows the writer, though its JSON:API does not', async () => {
    const found = await drupalRefLookup(AGENT).byLabel(OWNER, 'EDITOR2')

    expect(found).toEqual([{ id: 'uuid-2', label: 'editor2' }])
    expect(drupalFetchWithAuth.mock.calls[0]![0]).toEqual(AGENT)
  })

  it('refuses a label the account lookup does not show the writer', async () => {
    const { errors } = await resolveRefLabels([OWNER], { owner: 'stranger' }, drupalRefLookup(AGENT))

    expect(errors.owner).toEqual(['Nothing you may see is named "stranger". Give its id: {"id": "<uuid>"}.'])
    expect(drupalFetchWithAuth).toHaveBeenCalledOnce()
  })
})
