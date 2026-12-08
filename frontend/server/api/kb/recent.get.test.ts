import { describe, it, expect, vi, beforeEach } from 'vitest'
import handler from './recent.get'
import { makeEvent } from '../../test-support/h3'

/**
 * The recently changed pages: one JSON:API request, newest first, optionally
 * of one space.
 */

const drupalFetch = vi.fn()

vi.mock('../../utils/drupal', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/drupal')>()),
  drupalFetch: (...args: unknown[]) => drupalFetch(...args),
}))

const DOCUMENT = {
  data: [{
    id: 'a',
    attributes: { title: 'A', path: { alias: '/eng/a' }, changed: '2026-07-20T10:00:00+00:00' },
    relationships: { field_kb_space: { data: { id: 'space-uuid' } } },
  }],
  included: [{ type: 'openkb_space--openkb_space', id: 'space-uuid', attributes: { label: 'Engineering' } }],
}

describe('GET /api/kb/recent', () => {
  beforeEach(() => {
    drupalFetch.mockReset().mockResolvedValue(DOCUMENT)
  })

  it('lists the pages with their space and last change', async () => {
    expect(await handler(makeEvent())).toEqual([{
      id: 'a',
      title: 'A',
      path: '/eng/a',
      space: { id: 'space-uuid', name: 'Engineering' },
      changed: Date.parse('2026-07-20T10:00:00+00:00'),
    }])
    const path = decodeURIComponent(drupalFetch.mock.calls[0]![1] as string)
    expect(path).toContain('sort=-changed,-drupal_internal__nid')
    expect(path).toContain('page[limit]=8')
    expect(path).not.toContain('filter')
  })

  it('narrows to one space', async () => {
    await handler(makeEvent(undefined, { path: '/api/kb/recent?space=space-uuid' }))
    const path = decodeURIComponent(drupalFetch.mock.calls[0]![1] as string)
    expect(path).toContain('filter[field_kb_space.id]=space-uuid')
  })
})
