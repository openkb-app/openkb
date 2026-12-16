import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OkbUser } from '#shared/utils/user'

const JSON_API = 'application/vnd.api+json'

/**
 * Keeps the signed-in account's `preferred_langcode` on the UI language. It
 * is recorded only: mails go out in the sender's UI language, and the UI's
 * language is the `okb_locale` cookie's.
 *
 * Browser only, as a write needs the session's CSRF token.
 */
export function useAccountLanguage(): void {
  if (import.meta.server) {
    return
  }
  const { data: user } = useNuxtData<OkbUser>(CURRENT_USER_KEY)
  const { locale } = useI18n()
  watchAccountLanguage(user, locale)
}

/**
 * Writes the locale to the account when `/api/me` loads and when the locale
 * changes, each time the two differ.
 */
export function watchAccountLanguage(user: Ref<OkbUser | null | undefined>, locale: Ref<string>): void {
  watch([user, locale], () => writeAccountLanguage(user, locale.value), { immediate: true })
}

/**
 * Stores the langcode as the account's `preferred_langcode` when it differs.
 *
 * - Nothing for an anonymous session.
 * - On success the `/api/me` value takes the langcode, so it is not written again.
 * - A refused write (e.g. a language Drupal has not enabled) changes nothing;
 *   the next `/api/me` load tries again.
 */
async function writeAccountLanguage(user: Ref<OkbUser | null | undefined>, langcode: string): Promise<void> {
  const account = user.value
  if (!account?.uuid || account.langcode === langcode) {
    return
  }
  try {
    await csrfFetch(`/api/drupal/jsonapi/user/user/${account.uuid}`, {
      method: 'PATCH',
      headers: { 'Content-Type': JSON_API, 'Accept': JSON_API },
      body: {
        data: {
          type: 'user--user',
          id: account.uuid,
          attributes: { preferred_langcode: langcode },
        },
      },
    })
  }
  catch {
    return
  }
  if (user.value === account) {
    user.value = { ...account, langcode }
  }
}
