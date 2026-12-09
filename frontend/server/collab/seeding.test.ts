import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Hocuspocus } from '@hocuspocus/server'
import type { FieldSource } from '../utils/drupal-fields'

const fetchCeWorkingCopy = vi.fn()

vi.mock('../utils/drupal', () => ({
  fetchCeWorkingCopy: (...args: unknown[]) => fetchCeWorkingCopy(...args),
  fetchInlineComments: vi.fn(),
}))
vi.mock('../utils/collab-identity', () => ({
  collabIdentityConfigured: () => true,
  asCollabServer: (run: (auth: Record<string, string>) => Promise<unknown>) => run({}),
}))

const { nodeIdOfDocument, Seeding } = await import('./seeding')

/** A Seeding with no live documents. */
function seeding() {
  return new Seeding({
    hp: { documents: new Map() } as unknown as Hocuspocus,
    fieldSource: { fetchSpecs: async () => null } as unknown as FieldSource,
    waitIdle: async () => {},
    rebaseAfterReseed: () => {},
  })
}

describe('Seeding working-copy read', () => {
  afterEach(() => {
    fetchCeWorkingCopy.mockReset()
  })

  it('answers every lane of a pass from one read', async () => {
    fetchCeWorkingCopy.mockResolvedValue({ page: { changed: 5, body: 'Hi', blockMeta: '{}', id: 'u' }, props: {} })
    const seed = seeding()
    const [changed, body, meta] = await Promise.all([
      seed.fetchDrupalChanged(7),
      seed.fetchDrupalBody(7),
      seed.fetchDrupalBlockMeta(7),
    ])
    expect([changed, body, meta]).toEqual([5, 'Hi', '{}'])
    expect(fetchCeWorkingCopy).toHaveBeenCalledTimes(1)
  })

  it('reads Drupal again once the read is forgotten', async () => {
    fetchCeWorkingCopy.mockResolvedValue({ page: { changed: 5, body: 'Hi' }, props: {} })
    const seed = seeding()
    await seed.fetchDrupalBody(7)
    seed.forgetWorkingCopy(7)
    await seed.fetchDrupalBody(7)
    expect(fetchCeWorkingCopy).toHaveBeenCalledTimes(2)
  })
})

describe('nodeIdOfDocument', () => {
  it('reads the node id of a node document, and NaN otherwise', () => {
    expect(nodeIdOfDocument('node:42')).toBe(42)
    expect(nodeIdOfDocument('space:1')).toBeNaN()
  })
})
