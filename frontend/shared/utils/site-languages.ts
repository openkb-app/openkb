/**
 * The UI languages a site offers: the shipped locales Drupal has enabled.
 *
 * Drupal's language list (`/api/site-info`, via `/api/me`) says what a site
 * offers and in which order; the shipped locales say what the app can show.
 */

/** The site languages as `/api/me` answers them. */
export interface SiteLanguages {
  /** Enabled language codes, in the site's order. */
  languages: string[]
  /** The site's default language code. */
  defaultLanguage: string
}

/** What a session knows before Drupal answered: English only. */
export const FALLBACK_SITE_LANGUAGES: SiteLanguages = Object.freeze({
  languages: ['en'],
  defaultLanguage: 'en',
})

/** The shipped locale codes the site offers, in the site's order. */
export function offeredLocaleCodes(shipped: readonly string[], site: SiteLanguages): string[] {
  return site.languages.filter(code => shipped.includes(code))
}

/**
 * The locale to show for a detected or chosen one.
 *
 * One the site offers stays; anything else gets the site's default language,
 * else the first offered one.
 */
export function offeredLocale(wanted: string, shipped: readonly string[], site: SiteLanguages): string {
  const offered = offeredLocaleCodes(shipped, site)
  if (offered.includes(wanted)) {
    return wanted
  }
  if (offered.includes(site.defaultLanguage)) {
    return site.defaultLanguage
  }
  return offered[0] ?? wanted
}
