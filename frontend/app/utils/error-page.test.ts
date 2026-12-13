import { describe, it, expect } from 'vitest'
import { errorPageState } from './error-page'

describe('errorPageState', () => {
  it('keeps a bundle export refusal with its message', () => {
    expect(errorPageState({ statusCode: 413, statusMessage: 'A bundle holds at most 25 MB' }))
      .toEqual({ status: 413, reason: 'A bundle holds at most 25 MB' })
    expect(errorPageState({ statusCode: 409, statusMessage: 'Pages a and b share the file x.pdf' }))
      .toEqual({ status: 409, reason: 'Pages a and b share the file x.pdf' })
  })

  it('keeps 401, 403 and 404', () => {
    expect(errorPageState({ statusCode: 404, statusMessage: 'Not found' }).status).toBe(404)
    expect(errorPageState({ statusCode: 403 }).status).toBe(403)
    expect(errorPageState({ statusCode: 401 }).status).toBe(401)
  })

  it('shows no server text for an outage', () => {
    expect(errorPageState({ statusCode: 503, statusMessage: 'Upstream down' }))
      .toEqual({ status: 503, reason: '' })
  })

  it('reads an unclassified error as an outage', () => {
    expect(errorPageState({ statusCode: 302 })).toEqual({ status: 500, reason: '' })
    expect(errorPageState({})).toEqual({ status: 500, reason: '' })
    expect(errorPageState(null)).toEqual({ status: 500, reason: '' })
  })
})
