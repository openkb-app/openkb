import { defineEventHandler } from 'h3'
import { listSpaceNavigation } from '../../utils/spaces'

/**
 * Lists the KB spaces the session may read.
 *
 *   GET /api/spaces  →  [ { id, internalId, name, slug, description,
 *                           pageCount, canManage, canWrite }, … ]
 *
 * A space's roster and page tree are its own read: `GET /api/spaces/<slug>`.
 */
export default defineEventHandler(event => listSpaceNavigation(event))
