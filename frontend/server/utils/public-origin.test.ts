import { afterEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { publicOrigin } from './public-origin'
import { makeEvent } from '../test-support/h3'

/** A request that reached the app on an internal origin. */
function internalCall(): H3Event {
  const event = makeEvent({})
  event.node.req.headers['host'] = 'openkb-frontend:3000'
  return event as unknown as H3Event
}

describe('publicOrigin', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('answers the origin DRUPAL_FRONTEND_BASE_URL names, whatever the request reached', () => {
    vi.stubEnv('DRUPAL_FRONTEND_BASE_URL', 'https://kb.example/')
    expect(publicOrigin(internalCall())).toBe('https://kb.example')
  })

  it('answers the origin the client reached where none is configured', () => {
    vi.stubEnv('DRUPAL_FRONTEND_BASE_URL', '')
    expect(publicOrigin(internalCall())).toBe('http://openkb-frontend:3000')
  })
})
