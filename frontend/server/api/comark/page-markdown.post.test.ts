import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { sidecarKey, SIDECAR_SECRET_HEADER } from '../../utils/sidecar-secret'
import { makeEvent } from '../../test-support/h3'
import handler from './page-markdown.post'

const rawBody = vi.hoisted(() => vi.fn())
vi.mock('../../utils/capped-body', () => ({ PAGE_BODY_MAX_BYTES: 1024, readCappedBody: (...a: unknown[]) => rawBody(...a) }))

/** A sidecar call carrying the given payload, with the shared key. */
function call(payload: unknown, key = sidecarKey('shared')): H3Event {
  rawBody.mockResolvedValue(Buffer.from(JSON.stringify(payload)))
  return makeEvent({ [SIDECAR_SECRET_HEADER]: key }, { method: 'POST' }) as unknown as H3Event
}

const PAGE = {
  title: 'Getting started',
  fields: { type: 'guide', owner: { id: 'u-1', label: 'Ada' }, tags: [] },
  moderationState: 'published',
  blockMeta: '',
  names: { users: {}, agents: {} },
  changed: 1000,
  body: 'A claim.:citation{nid="42" block="b-1"} Hidden.:citation{nid="7"} {#b-2}',
  pages: { 42: { title: 'Guide', path: '/general/guide' } },
}

describe('POST /api/comark/page-markdown', () => {
  beforeEach(() => {
    process.env.OKB_COLLAB_CLIENT_SECRET = 'shared'
    vi.stubEnv('DRUPAL_FRONTEND_BASE_URL', 'https://kb.example/')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('writes the OKF frontmatter above the body, the sources from the pages Drupal sent, on the public origin', async () => {
    const { markdown } = await handler(call(PAGE))

    expect(markdown).toBe([
      '---',
      'type: guide',
      'title: Getting started',
      'status: stable',
      'x-openkb-owner: Ada',
      'generated:',
      '  by: process:openkb',
      '  at: 1970-01-01T00:16:40Z',
      'sources:',
      '  - id: guide-b-1',
      '    resource: https://kb.example/general/guide#b-1',
      '    title: Guide',
      '  - id: node-7',
      '    resource: https://kb.example/node/7',
      '---',
      '',
      PAGE.body,
    ].join('\n'))
  })

  it('refuses a call without the key', async () => {
    await expect(handler(call(PAGE, 'wrong'))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('refuses a payload without a body', async () => {
    await expect(handler(call({ ...PAGE, body: undefined }))).rejects.toMatchObject({ statusCode: 400 })
  })
})
