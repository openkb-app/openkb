/**
 * Preload for the built server: prints each request it sends to Drupal, and
 * the end of each response it answers, one line each on stdout.
 *
 * - `okb-drupal-request <method> <path>`
 * - `okb-response-finished`
 *
 * Read by render-requests.integration.test.ts.
 */
import dc from 'node:diagnostics_channel'

const drupalOrigin = new URL(process.env.DRUPAL_BASE_URL ?? 'http://localhost').origin

dc.subscribe('undici:request:create', ({ request }) => {
  if (request.origin !== drupalOrigin) {
    return
  }
  process.stdout.write(`okb-drupal-request ${request.method} ${request.path}\n`)
})

dc.subscribe('http.server.response.finish', () => {
  process.stdout.write('okb-response-finished\n')
})
