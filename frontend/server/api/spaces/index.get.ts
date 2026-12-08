import { defineEventHandler } from 'h3'
import { listSpaceNavigation } from '../../utils/spaces'

/**
 * Lists the KB spaces the session may read, each with its page tree.
 *
 *   GET /api/spaces  →  [ { id, internalId, name, slug, description,
 *                           outline, tree, canManage, canWrite }, … ]
 *
 * `outline` is the space's stored page tree, what an outline write sends as
 * its `expect`. `tree` holds every page the session may read, with title, path
 * and draft state. `canManage` and `canWrite` are the access answers the
 * chrome decides its controls from.
 */
export default defineEventHandler(event => listSpaceNavigation(event))
