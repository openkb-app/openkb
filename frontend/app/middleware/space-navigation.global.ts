import { loadSpaceNavigation } from '~/composables/useKbOutline'

/**
 * Loads the space of a page or space route, unless the loaded space covers it.
 *
 * - Server: awaited, so the sidebar tree is in the first paint.
 * - Client: not awaited; the page loads beside it and the previous tree stays
 *   until the answer.
 */
export default defineNuxtRouteMiddleware(async (to) => {
  if (to.name !== 'slug') return
  const loading = loadSpaceNavigation(to.path)
  if (import.meta.server) await loading
})
