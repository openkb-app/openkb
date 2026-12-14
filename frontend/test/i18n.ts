import { createI18n } from 'vue-i18n'

/** The shipped English message files, by path. */
export const EN_MESSAGE_FILES = import.meta.glob<Record<string, unknown>>('../i18n/locales/en/*.json', { eager: true, import: 'default' })

/** The English messages, merged as the i18n module merges a locale's files. */
export const EN_MESSAGES: Record<string, unknown> = Object.assign({}, ...Object.values(EN_MESSAGE_FILES))

/**
 * The app's i18n for a suite that renders a component outside Nuxt: English,
 * plus any fixture locales.
 */
export function createTestI18n(fixtureLocales: Record<string, Record<string, unknown>> = {}) {
  return createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: EN_MESSAGES, ...fixtureLocales },
  })
}
