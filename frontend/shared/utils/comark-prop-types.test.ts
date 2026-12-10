import { describe, expect, it } from 'vitest'
import { canonicalUserRefs, checkPropValue, comarkPropTypeSchemas, formatUserRefs, indexedTextOfPropValue, isIsoDate, parseUserRefs, UNKNOWN_USER_NAME, userRefNames } from './comark-prop-types'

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

  it('takes a list of uids, comma separated', () => {
    expect(checkPropValue(users, '7')).toBeNull()
    expect(checkPropValue(users, '7, 12')).toBeNull()
    expect(checkPropValue(users, 'adfasdf')).toMatch(/is not a list of uids/)
    expect(checkPropValue(users, '7,')).toMatch(/is not a list of uids/)
    expect(checkPropValue(users, '7, 7')).toBe('names a user twice')
  })

  it('checks and reads a user list by one rule', () => {
    for (const value of ['0', '007', '7,12', '7 , 12', 'Avery (0)', 'Avery (007)', 'Avery  (7)', ' Avery (7)', 'Sam (12),Avery (7)', 'junk, Sam Lee (12)', 'junk, 12']) {
      expect(checkPropValue(users, value), value).toMatch(/is not a list of uids/)
      expect(parseUserRefs(value), value).toEqual([])
    }
    for (const value of ['1', '7, 12', 'A (1)', 'Avery  Quinn (7), Sam (12)']) {
      expect(checkPropValue(users, value), value).toBeNull()
      expect(parseUserRefs(value).length, value).toBeGreaterThan(0)
    }
  })

  it('reads uids and the old form "Name (uid)", and writes uids', () => {
    expect(parseUserRefs('7, 12')).toEqual([7, 12])
    expect(parseUserRefs('Avery Quinn (7), 12')).toEqual([7, 12])
    expect(parseUserRefs('42 (7)')).toEqual([7])
    expect(checkPropValue(users, 'Avery (7), 7')).toBe('names a user twice')
    expect(formatUserRefs([7, 12])).toBe('7, 12')
    expect(canonicalUserRefs('Avery Quinn (7), Sam Lee (12)')).toBe('7, 12')
    expect(canonicalUserRefs('junk')).toBe('junk')
  })

  it('names the users of a value, an unknown uid by the placeholder', () => {
    expect(userRefNames('7, 99', { 7: 'Avery Quinn' })).toEqual(['Avery Quinn', UNKNOWN_USER_NAME])
    expect(userRefNames('Stored Name (7)', undefined)).toEqual([UNKNOWN_USER_NAME])
    expect(userRefNames(undefined, { 7: 'Avery Quinn' })).toEqual([])
  })

  it('refuses any value of a schema with a portable-check this site does not implement', () => {
    expect(checkPropValue({ 'type': 'string', 'portable-check': { 'acme:Isbn': {} } }, '978-3')).toBe('has an unknown portable-check acme:Isbn')
    expect(checkPropValue({ ...users, 'portable-check': { 'openkb:UserRef': {}, 'acme:Team': {} } }, '7')).toBe('has an unknown portable-check acme:Team')
    expect(checkPropValue(users, '7')).toBeNull()
  })

  it('indexes a user list by the names it is given, an unknown uid by none', () => {
    expect(indexedTextOfPropValue(users, '7, 12, 99', { 7: 'Avery Quinn', 12: 'Sam Lee' })).toBe('Avery Quinn Sam Lee')
    expect(indexedTextOfPropValue(users, '7')).toBe('')
    expect(indexedTextOfPropValue(date, '2026-11-17')).toBe('2026-11-17')
  })
})
