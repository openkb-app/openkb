import type { RouteLocationNormalized } from 'vue-router'

// Pages that are a single question to answer, not pages of this app: they
// carry no navigation to wander off into. Everything else the catch-all serves
// keeps the full chrome, so the layout is set here rather than owned by the
// page — a page that switches the layout itself remounts the chrome, and with
// it the chat drawer's live conversation.
const BARE_PATHS = new Set(['/oauth/authorize', '/user/login', '/user/password'])

// The one-time login and the invite's accept page.
const BARE_PATTERNS = [/^\/user\/reset\//, /^\/invite\/\d+$/]

// The account form is bare only as the password step a one-time login leads to.
const RESET_EDIT_PATTERN = /^\/user\/\d+\/edit$/

/** Whether the route is a page answered on a bare card. */
function isBareRoute(to: RouteLocationNormalized): boolean {
  if (RESET_EDIT_PATTERN.test(to.path)) {
    return 'pass-reset-token' in to.query
  }
  return BARE_PATHS.has(to.path) || BARE_PATTERNS.some(pattern => pattern.test(to.path))
}

/**
 * Sets the bare layout on the pages answered on a bare card.
 */
export default defineNuxtRouteMiddleware((to) => {
  if (isBareRoute(to)) {
    setPageLayout('bare')
  }
})
