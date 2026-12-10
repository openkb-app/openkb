import { defineEventHandler, getQuery } from 'h3'
import { listSpaceNavigation, spaceNavigation } from '../../utils/spaces'

/**
 * Lists the KB spaces the session may read.
 *
 *   GET /api/spaces                  →  [ { id, internalId, name, slug, description,
 *                                           pageCount, canManage, canWrite }, … ]
 *   GET /api/spaces?outline=<path>   →  [ { …, outline, tree } ]
 *
 * `outline` narrows the list to the space the path belongs to — its own path or
 * one of its pages' — and adds that space's page tree: `outline` is the tree
 * as stored, what an outline write sends as its `expect`; `tree` holds every
 * page the session may read, with title, path and draft state. A path of no
 * readable space answers an empty list.
 */
export default defineEventHandler((event) => {
  const { outline } = getQuery(event)
  return typeof outline === 'string' ? spaceNavigation(event, outline) : listSpaceNavigation(event)
})
