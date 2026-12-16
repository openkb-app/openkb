import type { H3Event } from 'h3'
import { offeredLocale } from '#shared/utils/site-languages'

/** The cookie `@nuxtjs/i18n` keeps the UI language in (nuxt.config.ts). */
const LOCALE_COOKIE = 'okb_locale'

/**
 * The UI language among the site languages Drupal offers.
 *
 * - Every locale switch, the first detection included, lands on a locale the
 *   site enabled, else on its default language.
 * - Server: the request's cookies name that locale, so the Drupal reads of
 *   this render get it too.
 *
 * Runs before the i18n plugins, whose first detection calls the hook.
 */
export default defineNuxtPlugin({
  name: 'okb-site-languages',
  enforce: 'pre',
  setup(nuxtApp) {
    const event = useRequestEvent()
    nuxtApp.hook('i18n:beforeLocaleSwitch', async (switching) => {
      const { data: user } = await nuxtApp.runWithContext(() => fetchCurrentUser())
      const shipped: readonly string[] = nuxtApp.$i18n.localeCodes.value
      const offered = offeredLocale(switching.newLocale, shipped, user.value)
      switching.newLocale = offered as typeof switching.newLocale
      if (event) {
        setRequestLocaleCookie(event, switching.newLocale)
      }
    })
  },
})

/**
 * Puts the locale into the cookies the request forwards to Drupal.
 *
 * Needed on a first visit and when the locale is corrected: i18n sets its
 * cookie only on the response, while the Drupal reads of this render forward
 * the incoming request's cookies.
 */
function setRequestLocaleCookie(event: H3Event, locale: string): void {
  const request = event.node.req
  const others = (request.headers.cookie ?? '')
    .split(';')
    .map(cookie => cookie.trim())
    .filter(cookie => cookie && !cookie.startsWith(`${LOCALE_COOKIE}=`))
  request.headers.cookie = [...others, `${LOCALE_COOKIE}=${locale}`].join('; ')
}
