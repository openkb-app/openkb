import { describe, expect, it } from 'vitest'
import { checkPropValue, comarkPropTypeSchemas, formatUserRefs, indexedTextOfPropValue, isIsoDate, parseUserRefs } from './comark-prop-types'

describe('the typed comark props', () => {
  const date = comarkPropTypeSchemas.IsoDate!
  const users = comarkPropTypeSchemas.UserRefs!

  it('takes a real calendar date as YYYY-MM-DD only', () => {
    expect(isIsoDate('2026-11-17')).toBe(true)
    expect(isIsoDate('2024-02-29')).toBe(true)
    expect(isIsoDate('0099-01-01')).toBe(true)
    expect(isIsoDate('2026-11-1')).toBe(false)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('17.11.2026')).toBe(false)
    expect(checkPropValue(date, 'dfadf 31.12.2012')).toBe('is not a date as YYYY-MM-DD')
    expect(checkPropValue(date, '2026-11-17')).toBeNull()
  })

  it('takes a date between 1900 and 2999 only, so a half-typed year is refused', () => {
    expect(checkPropValue(date, '1900-01-01')).toBeNull()
    expect(checkPropValue(date, '2999-12-31')).toBeNull()
    expect(checkPropValue(date, '0202-11-20')).toBe('is not a date between 1900 and 2999')
    expect(checkPropValue(date, '0006-02-03')).toBe('is not a date between 1900 and 2999')
    expect(checkPropValue(date, '1899-12-31')).toBe('is not a date between 1900 and 2999')
    expect(checkPropValue(date, '3000-01-01')).toBe('is not a date between 1900 and 2999')
  })

  it('takes a list of users as "Name (uid)", comma separated', () => {
    expect(checkPropValue(users, 'Avery Quinn (7)')).toBeNull()
    expect(checkPropValue(users, 'Avery Quinn (7), Sam Lee (12)')).toBeNull()
    expect(checkPropValue(users, 'adfasdf')).toMatch(/is not a list of users/)
    expect(checkPropValue(users, 'Avery Quinn (7),')).toMatch(/is not a list of users/)
    expect(checkPropValue(users, 'Avery Quinn (7), Sam Lee (7)')).toBe('names a user twice')
  })

  it('checks and reads a user list by one rule', () => {
    for (const value of ['Avery (0)', 'Avery (007)', 'Avery  (7)', ' Avery (7)', 'Sam (12),Avery (7)', 'Sam (12) , Avery (7)', 'junk, Sam Lee (12)']) {
      expect(checkPropValue(users, value), value).toMatch(/is not a list of users/)
      expect(parseUserRefs(value), value).toEqual([])
    }
    for (const value of ['A (1)', 'Avery  Quinn (7), Sam (12)']) {
      expect(checkPropValue(users, value), value).toBeNull()
      expect(parseUserRefs(value).length, value).toBeGreaterThan(0)
    }
  })

  it('reads and writes a user list, a name keeping no comma or parenthesis', () => {
    expect(parseUserRefs('Avery Quinn (7), Sam Lee (12)')).toEqual([{ name: 'Avery Quinn', uid: 7 }, { name: 'Sam Lee', uid: 12 }])
    expect(formatUserRefs([{ name: 'Quinn, Avery (ops)', uid: 7 }, { name: 'Sam Lee', uid: 12 }])).toBe('Quinn Avery ops (7), Sam Lee (12)')
  })

  it('refuses any value of a schema with a portable-check this site does not implement', () => {
    expect(checkPropValue({ 'type': 'string', 'portable-check': { 'acme:Isbn': {} } }, '978-3')).toBe('has an unknown portable-check acme:Isbn')
    expect(checkPropValue({ ...users, 'portable-check': { 'openkb:UserRef': {}, 'acme:Team': {} } }, 'Avery Quinn (7)')).toBe('has an unknown portable-check acme:Team')
    expect(checkPropValue(users, 'Avery Quinn (7)')).toBeNull()
  })

  it('indexes a user list by its names', () => {
    expect(indexedTextOfPropValue(users, 'Avery Quinn (7), Sam Lee (12)')).toBe('Avery Quinn Sam Lee')
    expect(indexedTextOfPropValue(date, '2026-11-17')).toBe('2026-11-17')
  })
})
