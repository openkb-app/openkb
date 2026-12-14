import type { OkbUser } from '#shared/utils/user'

/** The cookie that carries the account's language into the server render. */
const UI_LANGUAGE_COOKIE = 'okb_ui_language'

/**
 * The UI language: the account's preferred language in Drupal
 * (`langcode` on `/api/me`), else the default locale.
 *
 * - The server render takes it from a cookie, so no page waits for `/api/me`.
 * - The chrome's `/api/me` read keeps the cookie current.
 * - The locale never changes in a rendered page: texts read at setup stay
 *   correct. A language that differs from the rendered one reloads the page
 *   once, when the account's language differs from the cookie.
 * - A language the app has no messages for stays on the default locale.
 */
export default defineNuxtPlugin({
  name: 'okb-ui-language',
  dependsOn: ['i18n:plugin'],
  async setup(nuxtApp) {
    const i18n = nuxtApp.$i18n
    const uiLanguage = useCookie<string | null>(UI_LANGUAGE_COOKIE, { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })

    /** The locale to render for a langcode: its own, or the default. */
    function localeFor(langcode: string | null | undefined): string {
      return langcode && i18n.localeCodes.value.includes(langcode) ? langcode : i18n.defaultLocale
    }

    if (import.meta.server) {
      const target = localeFor(uiLanguage.value)
      if (target !== i18n.locale.value) {
        await i18n.setLocale(target)
      }
    }

    // The chrome's `/api/me` read, which runs beside the page's own reads.
    const { data: user } = useNuxtData<OkbUser>(CURRENT_USER_KEY)
    watch(() => user.value?.langcode, (langcode) => {
      if (langcode === undefined) {
        return
      }
      const target = localeFor(langcode)
      uiLanguage.value = target
      if (import.meta.client && target !== i18n.locale.value) {
        // The cookie is written on the next tick; without it a reload loops.
        nextTick(() => {
          if (document.cookie.split('; ').includes(`${UI_LANGUAGE_COOKIE}=${target}`)) {
            window.location.reload()
          }
        })
      }
    }, { immediate: true })
  },
})
