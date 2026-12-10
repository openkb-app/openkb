import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fetchAccountNames, fetchAccountsByUid } from './account-names'

const drupalFetchWithAuth = vi.fn()
const collabIdentityConfigured = vi.fn()

vi.mock('./drupal', () => ({
  drupalFetchWithAuth: (...a: unknown[]) => drupalFetchWithAuth(...a),
}))
vi.mock('./collab-identity', () => ({
  collabIdentityConfigured: () => collabIdentityConfigured(),
  asCollabServer: (run: (auth: Record<string, string>) => Promise<unknown>) => run({ Authorization: 'Bearer collab' }),
}))

/** One account as Drupal's user lookup answers it. */
function userRow(uid: number, name: string) {
  return { uid, name }
}

describe('fetchAccountNames', () => {
  beforeEach(() => {
    drupalFetchWithAuth.mockReset()
    collabIdentityConfigured.mockReset().mockReturnValue(true)
  })

  it('reads names as the collab server, not the caller', async () => {
    drupalFetchWithAuth.mockResolvedValue({ users: [userRow(2, 'editor2-renamed'), userRow(3, 'agent-owner')] })

    const names = await fetchAccountNames([2, 3, 2, 0])

    expect(names).toEqual(new Map([[2, 'editor2-renamed'], [3, 'agent-owner']]))
    expect(drupalFetchWithAuth).toHaveBeenCalledOnce()
    expect(drupalFetchWithAuth.mock.calls[0]![0]).toEqual({ Authorization: 'Bearer collab' })
    expect(drupalFetchWithAuth.mock.calls[0]![1]).toBe('/openkb/users?uids=2%2C3')
  })

  it('reads nothing without a collab identity', async () => {
    collabIdentityConfigured.mockReturnValue(false)

    expect(await fetchAccountNames([2])).toEqual(new Map())
    expect(drupalFetchWithAuth).not.toHaveBeenCalled()
  })

  it('answers no names when the lookup fails', async () => {
    drupalFetchWithAuth.mockRejectedValue(new Error('503'))

    expect(await fetchAccountNames([2])).toEqual(new Map())
  })
})

describe('fetchAccountsByUid', () => {
  beforeEach(() => {
    drupalFetchWithAuth.mockReset()
  })

  it('asks for at most one lookup page of uids', async () => {
    drupalFetchWithAuth.mockResolvedValue({ users: [userRow(1, 'admin')] })
    const uids = Array.from({ length: 60 }, (_, index) => index + 1)

    expect(await fetchAccountsByUid({ Authorization: 'Bearer agent' }, uids)).toEqual([userRow(1, 'admin')])
    const path = drupalFetchWithAuth.mock.calls[0]![1] as string
    const asked = new URLSearchParams(path.split('?')[1]).get('uids')!.split(',')
    expect(asked).toHaveLength(50)
  })

  it('asks nothing for no uids', async () => {
    expect(await fetchAccountsByUid({}, [])).toEqual([])
    expect(drupalFetchWithAuth).not.toHaveBeenCalled()
  })
})
