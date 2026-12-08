import { sharedFieldSource } from './drupal-fields'
import { drupalBaseUrl, publicDrupalBaseUrl } from './drupal'
import { trustedHosts, type AllowedHtml } from '#shared/utils/comark-tree'

/**
 * One source for every server-side consumer — the read page's CE enrichment
 * and the search-index projection — through the process-wide schema cache, so
 * a page render costs no extra request.
 */
export function bodyAllowedHtml(): Promise<AllowedHtml | undefined> {
  return sharedFieldSource(drupalBaseUrl()).fetchAllowedHtml()
}

/** The site's trusted hosts (`ai.settings:allowed_hosts`), through the same cache. */
export function listedAllowedHosts(): Promise<string[]> {
  return sharedFieldSource(drupalBaseUrl()).fetchAllowedHosts()
}

/** The hosts a tree trusts: the listed ones, the frontend's and Drupal's. */
export async function bodyTrustedHosts(): Promise<string[]> {
  return trustedHosts(await listedAllowedHosts(), [process.env.DRUPAL_FRONTEND_BASE_URL, publicDrupalBaseUrl()])
}
