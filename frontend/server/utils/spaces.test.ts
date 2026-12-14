import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  canCreateSpace,
  createSpace,
  readSpace,
  spacePatchBody,
  writeOutline,
  writeSpace,
} from './spaces'
import { SPACE_CREATE_PERMISSION } from '#shared/utils/kb-spaces'
import { makeEvent, stubFetch } from '../test-support/h3'

/**
 * Pins the space contract the members UI and the sidebar depend on: one space
 * is one Drupal read (detail, roster, tree), and a roster write replaces the
 * roster fields wholesale.
 */

beforeEach(() => {
  vi.stubGlobal('useRuntimeConfig', () => ({ drupalBaseUrl: 'http://drupal.test/' }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Drupal's answer for one space: `GET /openkb/spaces?outline=/<slug>`. */
function spaceAnswer(overrides: Record<string, unknown> = {}) {
  return {
    body: {
      spaces: [{
        uuid: 'space-uuid',
        id: 7,
        slug: 'product-design',
        name: 'Product & Design',
        description: 'Docs.',
        access: 'write',
        moderated: false,
        agent_review: true,
        trust: 'high',
        read_access: 'all_users',
        pageCount: 1,
        outline: [{ id: 'page-a' }],
        tree: [{ id: 'page-a', title: 'A', path: '/product-design/a', draft: false, children: [] }],
        managers: [{ id: 'user-b', uid: 5, name: 'Bob B.' }],
        members: [],
        viewers: [],
        ...overrides,
      }],
    },
  }
}

describe('readSpace', () => {
  it('reads the space, its roster and its tree in one request', async () => {
    const calls = stubFetch({ '/openkb/spaces?outline=%2Fproduct-design': spaceAnswer() })
    expect(await readSpace(makeEvent(), 'product-design')).toEqual({
      id: 'space-uuid',
      internalId: 7,
      name: 'Product & Design',
      slug: 'product-design',
      description: 'Docs.',
      readAccess: 'all_users',
      moderation: false,
      agentReview: true,
      trust: 'high',
      pageCount: 1,
      outline: [{ id: 'page-a', children: [] }],
      tree: [{ id: 'page-a', title: 'A', path: '/product-design/a', draft: false, children: [] }],
      managers: [{ id: 'user-b', uid: 5, name: 'Bob B.' }],
      members: [],
      viewers: [],
    })
    expect(calls).toHaveLength(1)
  })

  it('answers null for a slug of no readable space', async () => {
    stubFetch({ '/openkb/spaces?outline=': { body: { spaces: [] } } })
    expect(await readSpace(makeEvent(), 'nope')).toBeNull()
  })
})

describe('writeSpace', () => {
  it('PATCHes the space and re-reads it by slug', async () => {
    const calls = stubFetch({
      '/jsonapi/openkb_space/openkb_space/space-uuid': { body: {} },
      '/openkb/spaces?outline=%2Fproduct-design': spaceAnswer(),
    })
    const settings = { managers: ['user-b'], members: ['user-a'], viewers: [] }
    const space = await writeSpace(makeEvent(), { id: 'space-uuid', slug: 'product-design' }, settings)
    const patch = calls.find(c => c.init.method === 'PATCH')!
    expect(JSON.parse(String(patch.init.body))).toEqual(spacePatchBody('space-uuid', settings))
    expect(space?.managers).toEqual([{ id: 'user-b', uid: 5, name: 'Bob B.' }])
  })
})

describe('spacePatchBody', () => {
  it('replaces every roster field in one PATCH', () => {
    expect(spacePatchBody('space-uuid', { managers: ['user-c'], members: ['user-a'], viewers: ['user-b'] })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        relationships: {
          managers: { data: [{ type: 'user--user', id: 'user-c' }] },
          members: { data: [{ type: 'user--user', id: 'user-a' }] },
          viewers: { data: [{ type: 'user--user', id: 'user-b' }] },
        },
      },
    })
  })

  it('clears a roster with an empty array, not a missing key', () => {
    const body = spacePatchBody('space-uuid', { members: [], managers: ['user-b'] })
    expect((body.data as { relationships: Record<string, unknown> }).relationships.members).toEqual({ data: [] })
  })

  it('writes read access on its own, leaving the roster untouched', () => {
    // A read-access flip must not rewrite the roster: whoever toggles it is not
    // necessarily holding the current member list.
    expect(spacePatchBody('space-uuid', { readAccess: 'members_only' })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { read_access: 'members_only' },
      },
    })
  })

  it('sends moderation off — the falsy value the whole toggle exists for', () => {
    // A truthiness check here would make the control one-way: turning
    // moderation on would save and turning it off would send an empty body.
    expect(spacePatchBody('space-uuid', { moderation: false })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { field_kb_moderation: false },
      },
    })
  })

  it('writes an emptied description — a cleared field is a change', () => {
    expect(spacePatchBody('space-uuid', { description: '' })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { description: '' },
      },
    })
  })

  it('carries read access and moderation in one attributes object', () => {
    expect(spacePatchBody('space-uuid', { readAccess: 'members_only', moderation: true })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { read_access: 'members_only', field_kb_moderation: true },
      },
    })
  })

  it('sends the agent-review flag off, the same way the moderation one goes', () => {
    expect(spacePatchBody('space-uuid', { agentReview: false })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { field_kb_agent_review: false },
      },
    })
  })
})

describe('the space trust level', () => {
  it('sends the trust level as the space field', () => {
    expect(spacePatchBody('space-uuid', { trust: 'lowest' })).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        id: 'space-uuid',
        attributes: { field_kb_trust: 'lowest' },
      },
    })
  })
})

describe('the space outline', () => {
  const OUTLINE = [{ id: 'page-a', children: [{ id: 'page-b', children: [] }] }]

  it('writes the tree through the outline route, naming the tree it replaces', async () => {
    const calls = stubFetch({
      '/openkb/space/7/outline': { body: { outline: [{ id: 'page-a' }] } },
    })
    const stored = await writeOutline(makeEvent(), 7, OUTLINE, [{ id: 'page-a', children: [] }])
    expect(stored).toEqual([{ id: 'page-a', children: [] }])

    const writes = calls.filter(c => c.init.method === 'PUT')
    expect(writes).toHaveLength(1)
    expect(writes[0]!.url).toContain('/openkb/space/7/outline')
    expect(JSON.parse(String(writes[0]!.init.body))).toEqual({
      outline: OUTLINE,
      expect: [{ id: 'page-a', children: [] }],
    })
  })

  it('touches the space and nothing else — no page is saved by a move', async () => {
    const calls = stubFetch({
      '/openkb/space/7/outline': { body: { outline: [] } },
    })
    await writeOutline(makeEvent(), 7, OUTLINE, [])
    expect(calls.some(c => c.url.includes('/jsonapi/node/'))).toBe(false)
    expect(calls.some(c => c.url.includes('/jsonapi/openkb_space/'))).toBe(false)
  })
})

describe('canCreateSpace', () => {
  const siteInfo = (permissions: Record<string, boolean>) =>
    stubFetch({ '/api/site-info': { body: { 'system.site': { name: 'OpenKB' }, permissions } } })

  it('reads the permission answer off site-info, rendering no page', async () => {
    const calls = siteInfo({ [SPACE_CREATE_PERMISSION]: true })
    expect(await canCreateSpace(makeEvent())).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('http://drupal.test/api/site-info?_format=json')
    expect((calls[0]!.init.method ?? 'GET')).toBe('GET')
    expect(calls.some(c => c.url.includes('/ce-api/'))).toBe(false)
  })

  it('is false when the session does not hold the permission', async () => {
    siteInfo({ [SPACE_CREATE_PERMISSION]: false })
    expect(await canCreateSpace(makeEvent())).toBe(false)
  })

  it('is false when the permission is missing from the answer', async () => {
    siteInfo({})
    expect(await canCreateSpace(makeEvent())).toBe(false)
  })

  it('is false when the read fails, so a broken response never draws the CTA', async () => {
    stubFetch({ '/api/site-info': { status: 503 } })
    expect(await canCreateSpace(makeEvent())).toBe(false)
  })

  it('asks nothing for a session with no credential to ask with', async () => {
    const calls = siteInfo({ [SPACE_CREATE_PERMISSION]: true })
    expect(await canCreateSpace(makeEvent({}))).toBe(false)
    expect(calls).toHaveLength(0)
  })
})

/** A space as JSON:API answers its create. */
const CREATED = { id: 'space-uuid', attributes: { label: 'Product & Design', path: { alias: '/product-design' } } }

describe('createSpace', () => {
  it('POSTs the space and answers with the id and the saved slug, no re-fetch', async () => {
    const calls = stubFetch({
      '/jsonapi/openkb_space/openkb_space': { status: 201, body: { data: CREATED } },
    })
    const created = await createSpace(makeEvent(), {
      name: 'Product & Design',
      description: 'Docs.',
      readAccess: 'all_users',
      moderation: false,
      agentReview: false,
    })

    const post = calls.find(c => c.init.method === 'POST')!
    expect(JSON.parse(String(post.init.body))).toEqual({
      data: {
        type: 'openkb_space--openkb_space',
        attributes: {
          label: 'Product & Design',
          description: 'Docs.',
          read_access: 'all_users',
          field_kb_moderation: false,
          field_kb_agent_review: false,
        },
      },
    })
    // The slug comes off the POST response — there is exactly one POST and no
    // follow-up GET of the created space.
    expect(created).toEqual({ id: 'space-uuid', slug: 'product-design' })
    expect(calls.filter(c => c.init.method === 'POST')).toHaveLength(1)
    expect(calls.some(c => c.url.includes('/jsonapi/openkb_space/openkb_space/space-uuid'))).toBe(false)
  })

  it('sends only what the surface set — the rest stays Drupal\'s defaults', async () => {
    const calls = stubFetch({
      '/jsonapi/openkb_space/openkb_space': { status: 201, body: { data: CREATED } },
    })
    await createSpace(makeEvent(), { name: 'Ops' })
    const post = calls.find(c => c.init.method === 'POST')!
    // No description, no read-access, no moderation keys — members-only +
    // moderated are the field defaults, and naming them here would be a second source.
    expect(JSON.parse(String(post.init.body)).data.attributes).toEqual({ label: 'Ops' })
  })

  it('rejects a 2xx that carries no space as an upstream failure', async () => {
    stubFetch({ '/jsonapi/openkb_space/openkb_space': { status: 201, body: {} } })
    await expect(createSpace(makeEvent(), { name: 'Ops' })).rejects.toMatchObject({ statusCode: 503 })
  })

  it('rejects a created space that carries no slug the same way', async () => {
    stubFetch({
      '/jsonapi/openkb_space/openkb_space': { status: 201, body: { data: { id: 'space-uuid', attributes: {} } } },
    })
    await expect(createSpace(makeEvent(), { name: 'Ops' })).rejects.toMatchObject({ statusCode: 503 })
  })
})
