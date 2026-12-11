import { describe, expect, it } from 'vitest'
import { openAnswerStillHolds } from './useEditorSession'

describe('openAnswerStillHolds', () => {
  const openedAt = 1_000_000

  it('reuses the open\'s answer for a prompt first authentication', () => {
    expect(openAnswerStillHolds(openedAt, false, openedAt + 4_999)).toBe(true)
  })

  it('asks again once the answer is 5 s old', () => {
    expect(openAnswerStillHolds(openedAt, false, openedAt + 5_000)).toBe(false)
  })

  it('asks again after a failed authentication', () => {
    expect(openAnswerStillHolds(openedAt, true, openedAt + 10)).toBe(false)
  })

  it('asks again once the answer was used', () => {
    expect(openAnswerStillHolds(null, false, openedAt + 10)).toBe(false)
  })
})
