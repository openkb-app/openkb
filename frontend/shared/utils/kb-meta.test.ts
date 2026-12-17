import { describe, expect, it } from 'vitest'
import {
  absoluteDate,
  absoluteDateTime,
  changedToMs,
  lastUpdatedLabel,
  ownerInitials,
  referenceLabels,
} from './kb-meta'

describe('referenceLabels', () => {
  it('reads the label of each reference item, in field order', () => {
    expect(referenceLabels([
      { uuid: 't-24', label: 'platform' },
      { uuid: 't-25', label: 'search' },
    ])).toEqual(['platform', 'search'])
  })

  it('reads a single-value reference, which ships one object rather than a list', () => {
    expect(referenceLabels({ uuid: 'u-1', label: 'marta' })).toEqual(['marta'])
  })

  it('drops items whose entity the session may not view', () => {
    expect(referenceLabels([
      { uuid: 't-1' },
      { uuid: 't-2', label: '  ' },
      { uuid: 't-3', label: 'visible' },
    ])).toEqual(['visible'])
  })

  it('answers empty for an absent field', () => {
    expect(referenceLabels(undefined)).toEqual([])
    expect(referenceLabels(null)).toEqual([])
  })
})

describe('changedToMs', () => {
  it('converts Drupal epoch seconds to milliseconds', () => {
    expect(changedToMs('1785077569')).toBe(1785077569000)
    expect(changedToMs(1785077569)).toBe(1785077569000)
  })

  it('rejects what cannot be a timestamp', () => {
    expect(changedToMs(undefined)).toBeNull()
    expect(changedToMs('')).toBeNull()
    expect(changedToMs('not-a-number')).toBeNull()
    expect(changedToMs(0)).toBeNull()
  })
})

describe('lastUpdatedLabel', () => {
  const now = 1785077569000

  /** The label in English, as the English UI renders it. */
  const en = (ms: number | null) => lastUpdatedLabel(ms, now, 'en', 'just now')

  /** The label in German, as the German UI renders it. */
  const de = (ms: number | null) => lastUpdatedLabel(ms, now, 'de', 'gerade eben')

  it('buckets from minutes up to months', () => {
    expect(en(now - 30_000)).toBe('just now')
    expect(en(now - 5 * 60_000)).toBe('5 minutes ago')
    expect(en(now - 3 * 3_600_000)).toBe('3 hours ago')
    expect(en(now - 2 * 86_400_000)).toBe('2 days ago')
    expect(en(now - 3 * 7 * 86_400_000)).toBe('3 weeks ago')
    expect(en(now - 200 * 86_400_000)).toBe('6 months ago')
  })

  it('speaks the UI language', () => {
    expect(de(now - 30_000)).toBe('gerade eben')
    expect(de(now - 5 * 60_000)).toBe('vor 5 Minuten')
    expect(de(now - 3_600_000)).toBe('vor 1 Stunde')
    expect(de(now - 2 * 86_400_000)).toBe('vorgestern')
    expect(de(now - 3 * 7 * 86_400_000)).toBe('vor 3 Wochen')
    expect(de(now - 200 * 86_400_000)).toBe('vor 6 Monaten')
  })

  it('reads a clock that runs behind as "just now" rather than the future', () => {
    expect(en(now + 60_000)).toBe('just now')
    expect(de(now + 60_000)).toBe('gerade eben')
  })

  it('has no label without a timestamp', () => {
    expect(en(null)).toBeNull()
  })
})

describe('absoluteDate', () => {
  it('renders the ISO date for the tooltip', () => {
    expect(absoluteDate(1785077569000)).toBe('2026-07-26')
    expect(absoluteDate(null)).toBeNull()
  })
})

describe('ownerInitials', () => {
  it('takes first and last initial of a display name', () => {
    expect(ownerInitials('Marta Vogel')).toBe('MV')
    expect(ownerInitials('Ada B. Lovelace')).toBe('AL')
  })

  it('takes two characters of a single-word username', () => {
    expect(ownerInitials('admin')).toBe('AD')
  })

  it('is empty for no name', () => {
    expect(ownerInitials(undefined)).toBe('')
    expect(ownerInitials('   ')).toBe('')
  })
})

describe('absoluteDateTime', () => {
  it('names the moment to the second, in UTC', () => {
    expect(absoluteDateTime(1785077569000)).toBe('2026-07-26 14:52:49 UTC')
    expect(absoluteDateTime(null)).toBeNull()
  })
})
