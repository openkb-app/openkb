import { defineEventHandler, createError } from 'h3'
import { renderStoredBody, textChanged } from '../../utils/comark-render'
import { PAGE_BODY_MAX_BYTES, readCappedBody } from '../../utils/capped-body'
import { requireSidecarSecret } from '../../utils/sidecar-secret'

/**
 * Re-spells a page body as comark writes it, for Drupal's
 * `\Drupal\openkb_workflow\BodyRenderer`: every body Drupal stores outside a
 * collab checkpoint, and the re-spelling post updates.
 *
 *   POST /api/comark/render   { "markdown": "…" }
 *
 * - Returns { markdown, textChanged }: the body as the editor writes it
 *   (`renderStoredBody`), and whether text of the stored one is not in it
 *   (`textChanged`).
 * - Internal: requires the key derived from the shared secret
 *   (`requireSidecarSecret`).
 */
export default defineEventHandler(async (event) => {
  requireSidecarSecret(event)
  const raw = await readCappedBody(event, PAGE_BODY_MAX_BYTES)
  let body: { markdown?: unknown } | undefined
  try {
    body = raw.byteLength > 0 ? JSON.parse(raw.toString('utf8')) : undefined
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid JSON body' })
  }
  if (typeof body?.markdown !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'Missing markdown' })
  }
  const markdown = await renderStoredBody(body.markdown)
  return { markdown, textChanged: await textChanged(body.markdown, markdown) }
})
