import { createError, defineEventHandler, getRouterParam } from 'h3'
import { readSpace } from '../../utils/spaces'

/**
 * One space with its roster and page tree, addressed by the slug the sidebar
 * links with.
 *
 *   GET /api/spaces/<slug>  →  { id, internalId, name, slug, description,
 *                                readAccess, moderation, agentReview, pageCount,
 *                                managers, members, viewers, outline, tree }
 *
 * One Drupal read, shared by every caller of the same level in the space.
 * `outline` is the tree as stored, what an outline write sends as its
 * `expect`; `tree` holds every page the session may read, drafts for the
 * space's writers only. 404 for a slug of no space the session may read.
 */
export default defineEventHandler(async (event) => {
  const slug = String(getRouterParam(event, 'space') ?? '')
  const space = await readSpace(event, slug)
  if (!space) throw createError({ statusCode: 404, statusMessage: 'Space not found' })
  return space
})
