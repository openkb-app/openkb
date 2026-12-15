import { describe, it, expect, beforeEach, vi } from 'vitest'
import { nextTick, ref, watch } from 'vue'
import { ANONYMOUS_USER, type OkbUser } from '#shared/utils/user'
import { watchAccountLanguage } from './useAccountLanguage'

const csrfFetchMock = vi.fn()

beforeEach(() => {
  csrfFetchMock.mockReset().mockResolvedValue({})
  vi.stubGlobal('csrfFetch', csrfFetchMock)
  vi.stubGlobal('watch', watch)
})

/** A signed-in account whose stored language is `langcode`. */
function account(langcode: string | null): OkbUser {
  return { ...ANONYMOUS_USER, name: 'editor1', uid: 3, uuid: 'u-3', langcode }
}

/** Lets the write and the watch it triggers settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await nextTick()
  }
}

/**
 * The account's `preferred_langcode` follows the UI language: one write when
 * `/api/me` loads with another value or the locale switches, none otherwise.
 */
describe('watchAccountLanguage', () => {
  it('writes the locale once when /api/me loads with another value', async () => {
    const user = ref<OkbUser>(account('en'))
    watchAccountLanguage(user, ref('de'))
    await settle()
    expect(csrfFetchMock).toHaveBeenCalledTimes(1)
    expect(csrfFetchMock).toHaveBeenCalledWith('/api/drupal/jsonapi/user/user/u-3', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/vnd.api+json', 'Accept': 'application/vnd.api+json' },
      body: { data: { type: 'user--user', id: 'u-3', attributes: { preferred_langcode: 'de' } } },
    })
    expect(user.value.langcode).toBe('de')
  })

  it('writes nothing when the values match', async () => {
    watchAccountLanguage(ref(account('de')), ref('de'))
    await settle()
    expect(csrfFetchMock).not.toHaveBeenCalled()
  })

  it('writes once after a switch', async () => {
    const locale = ref('en')
    watchAccountLanguage(ref(account('en')), locale)
    await settle()
    locale.value = 'de'
    await settle()
    expect(csrfFetchMock).toHaveBeenCalledTimes(1)
    expect(csrfFetchMock.mock.calls[0]?.[1].body.data.attributes).toEqual({ preferred_langcode: 'de' })
  })

  it('writes nothing for an anonymous session', async () => {
    const user = ref<OkbUser | undefined>(undefined)
    watchAccountLanguage(user, ref('de'))
    user.value = ANONYMOUS_USER
    await settle()
    expect(csrfFetchMock).not.toHaveBeenCalled()
  })

  it('keeps the /api/me value on a refused write and retries on the next load', async () => {
    csrfFetchMock.mockRejectedValueOnce(Object.assign(new Error('Unprocessable'), { statusCode: 422 }))
    const user = ref<OkbUser>(account('en'))
    watchAccountLanguage(user, ref('de'))
    await settle()
    expect(csrfFetchMock).toHaveBeenCalledTimes(1)
    expect(user.value.langcode).toBe('en')

    user.value = account('en')
    await settle()
    expect(csrfFetchMock).toHaveBeenCalledTimes(2)
    expect(user.value.langcode).toBe('de')
  })
})
