import { describe, it, expect } from 'vitest'
import { aiOutputMode } from './useAllowedHtml'

describe('aiOutputMode', () => {
  it.each(['rewrite', 'delete', 'full_trust'] as const)('keeps the known mode %s', (mode) => {
    expect(aiOutputMode(mode)).toBe(mode)
  })

  it.each([
    ['an unknown value', 'trust_all'],
    ['a missing value', undefined],
    ['a failed schema', null],
  ])('reads %s as delete', (_label, value) => {
    expect(aiOutputMode(value)).toBe('delete')
  })
})
