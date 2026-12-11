import { describe, it, expect, vi, afterEach } from 'vitest'
import { createFieldSource } from './drupal-fields'
import { stubFetch } from '../test-support/h3'

const SCHEMA = {
  properties: {
    description: { type: 'string', 'x-field-name': 'field_kb_description' },
    owner: {
      type: 'object',
      'x-entity-reference': { entity_type: 'user' },
      'x-field-name': 'field_kb_owner',
    },
  },
  body: { allowedHtml: { p: [] } },
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('createFieldSource', () => {
  it('answers null for a schema read that outlasts the timeout', async () => {
    vi.stubEnv('OKB_COLLAB_DRUPAL_TIMEOUT_MS', '20')
    vi.resetModules()
    const { createFieldSource } = await import('./drupal-fields')
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    })))

    expect(await createFieldSource('http://drupal.test').fetchSpecs()).toBeNull()
  })

  it('reads the exposure contract off the published schema', async () => {
    stubFetch({ '/openkb/schema': { body: SCHEMA } })

    expect(await createFieldSource('http://drupal.test/').fetchSpecs()).toEqual([
      { key: 'description', name: 'field_kb_description', multiple: false, reference: false },
      { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true, entityType: 'user', bundles: [] },
    ])
  })

  it('carries the body format\'s allowed HTML off the same read', async () => {
    const urls = stubFetch({ '/openkb/schema': { body: SCHEMA } })
    const source = createFieldSource('http://drupal.test')

    await source.fetchSpecs()
    expect(await source.fetchAllowedHtml()).toEqual({ p: [] })
    expect(urls).toHaveLength(1)
  })

  it('caches the exposure contract instead of re-fetching it per poll tick', async () => {
    const urls = stubFetch({ '/openkb/schema': { body: SCHEMA } })
    let clock = 0
    const source = createFieldSource('http://drupal.test', () => clock)

    await source.fetchSpecs()
    clock = 30_000
    await source.fetchSpecs()
    expect(urls).toHaveLength(1)

    // Past the TTL a site-builder's exposure change has to be picked up.
    clock = 120_000
    await source.fetchSpecs()
    expect(urls).toHaveLength(2)
  })

  it('returns null — never a partial payload — when the schema is unreachable', async () => {
    stubFetch({ '/openkb/schema': { status: 500 } })
    expect(await createFieldSource('http://drupal.test').fetchSpecs()).toBeNull()
  })

  it('does not cache a failed schema fetch', async () => {
    const urls = stubFetch({ '/openkb/schema': { status: 503 } })
    const source = createFieldSource('http://drupal.test')

    await source.fetchSpecs()
    await source.fetchSpecs()

    expect(urls).toHaveLength(2)
  })
})
