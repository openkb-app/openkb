import type { H3Event } from 'h3'
import { resourceOrigin } from './oauth-metadata'

/**
 * This app's public origin: the one `DRUPAL_FRONTEND_BASE_URL` names, else the
 * one the client reached.
 *
 * Drupal's calls reach the app on an internal origin, so what a page links to
 * takes the configured one: the same for every reader.
 */
export function publicOrigin(event: H3Event): string {
  const configured = process.env.DRUPAL_FRONTEND_BASE_URL
  return configured ? new URL(configured).origin : resourceOrigin(event)
}
