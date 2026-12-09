import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../utils/csrf', () => ({ isSessionCsrfToken: async () => true }))

const { JoinGate } = await import('./join-gate')

/** Answers every join-access request with `status` and `body`. */
function drupalAnswers(status: number, body: unknown = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('JoinGate.canEdit', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads a 200 as Drupal\'s answer and caches it', async () => {
    const fetchMock = drupalAnswers(200, { update: true, denied_fields: [], account: { uid: 3, name: 'editor1' } })
    const gate = new JoinGate('http://drupal', () => {})
    const first = await gate.canEdit(7, 'SESS=a')
    await gate.canEdit(7, 'SESS=a')
    expect(first).toEqual({ allowed: true, denied: [], user: { uid: 3, name: 'editor1' }, reachable: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://drupal/openkb/node/7/join-access')
  })

  it.each([401, 403])('reads a %i as a denial Drupal decided', async (status) => {
    drupalAnswers(status)
    const gate = new JoinGate('http://drupal', () => {})
    expect(await gate.canEdit(7, 'SESS=a')).toMatchObject({ allowed: false, reachable: true })
  })

  it.each([404, 429, 502])('reads a %i as no answer, and caches nothing', async (status) => {
    const fetchMock = drupalAnswers(status)
    const gate = new JoinGate('http://drupal', () => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await gate.canEdit(7, 'SESS=a')).toMatchObject({ allowed: false, reachable: false })
    await gate.canEdit(7, 'SESS=a')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('asks again past the cache when fresh', async () => {
    const fetchMock = drupalAnswers(200, { update: true, denied_fields: [] })
    const gate = new JoinGate('http://drupal', () => {})
    await gate.canEdit(7, 'SESS=a')
    await gate.canEdit(7, 'SESS=a', true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('JoinGate.sessionStillValid', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('holds for a document with no captured session', async () => {
    const gate = new JoinGate('http://drupal', () => {})
    expect(await gate.sessionStillValid('node:7')).toBe(true)
  })
})
