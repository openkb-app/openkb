import { ACCOUNT_LOOKUP_LIMIT, isAccountUid } from '#shared/utils/account-lookup'
import { asCollabServer, collabIdentityConfigured } from './collab-identity'
import { drupalFetchWithAuth } from './drupal'

/** One account, as Drupal's user lookup answers it. */
export interface AccountHit {
  uid: number
  name: string
}

/**
 * Accounts from Drupal's user lookup (`GET /openkb/users`) by uid, as the
 * carrier `auth` names.
 */
export async function fetchAccountsByUid(
  auth: Record<string, string>,
  uids: number[],
): Promise<AccountHit[]> {
  const wanted = uids.slice(0, ACCOUNT_LOOKUP_LIMIT)
  if (wanted.length === 0) {
    return []
  }
  const query = new URLSearchParams({ uids: wanted.join(',') })
  const json = await drupalFetchWithAuth<{ users?: AccountHit[] }>(
    auth,
    `/openkb/users?${query}`,
    { headers: { Accept: 'application/json' } },
  )
  return json.users ?? []
}

/** Runs a lookup under one auth carrier. */
export type AccountCarrier = (run: (auth: Record<string, string>) => Promise<AccountHit[]>) => Promise<AccountHit[]>

/**
 * The current names of accounts, by uid; an unknown uid is absent.
 *
 * - Read as `carrier` names: the collab server by default.
 * - A failed lookup answers no names, never an error.
 */
export async function fetchAccountNames(
  uids: Iterable<number>,
  carrier?: AccountCarrier,
): Promise<Map<number, string>> {
  const wanted = [...new Set(uids)].filter(isAccountUid)
  const names = new Map<number, string>()
  if (wanted.length === 0) {
    return names
  }
  if (!carrier && !collabIdentityConfigured()) {
    return names
  }
  const run = carrier ?? asCollabServer
  try {
    for (let start = 0; start < wanted.length; start += ACCOUNT_LOOKUP_LIMIT) {
      const chunk = wanted.slice(start, start + ACCOUNT_LOOKUP_LIMIT)
      const page = await run(auth => fetchAccountsByUid(auth, chunk))
      for (const account of page) {
        names.set(account.uid, account.name)
      }
    }
  }
  catch (error) {
    // Names are a courtesy on top of the stored uids, never a reason to fail a read.
    console.error('[account-names] user lookup failed:', error)
  }
  return names
}
