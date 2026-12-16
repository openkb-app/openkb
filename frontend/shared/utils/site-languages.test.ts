import { describe, expect, it } from 'vitest'
import { offeredLocale, offeredLocaleCodes } from './site-languages'

const shipped = ['en', 'de']

describe('offeredLocaleCodes', () => {
  it('keeps the shipped locales the site enabled, in the site order', () => {
    expect(offeredLocaleCodes(shipped, { languages: ['fr', 'de', 'en'], defaultLanguage: 'de' })).toEqual(['de', 'en'])
  })

  it('offers one locale on a site with one language', () => {
    expect(offeredLocaleCodes(shipped, { languages: ['en'], defaultLanguage: 'en' })).toEqual(['en'])
  })
})

describe('offeredLocale', () => {
  const germanSite = { languages: ['de', 'en'], defaultLanguage: 'de' }
  const englishSite = { languages: ['en'], defaultLanguage: 'en' }

  it('keeps an offered locale', () => {
    expect(offeredLocale('en', shipped, germanSite)).toBe('en')
  })

  it('answers the default language for a locale the site did not enable', () => {
    expect(offeredLocale('de', shipped, englishSite)).toBe('en')
  })

  it('answers the default language for a locale the app does not ship', () => {
    expect(offeredLocale('fr', shipped, germanSite)).toBe('de')
  })

  it('answers the first offered locale when the default language is not shipped', () => {
    expect(offeredLocale('de', shipped, { languages: ['fr', 'en'], defaultLanguage: 'fr' })).toBe('en')
  })
})
