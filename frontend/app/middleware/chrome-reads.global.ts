/**
 * Starts the shell's shared reads together at the start of a server render.
 *
 * - They run beside the space navigation; the render, and with it the page
 *   read, waits for them.
 * - The components that ask for the same keys later join the read in flight.
 * - Not on pages without the shell:
 *   - the sign-in pages (`bare` layout): a session read there eats their status
 *     message; `bare-layout.global.ts` sets the layout first (file-name order);
 *   - pages without a layout (`/access-denied`): every anonymous visitor lands
 *     there.
 */
export default defineNuxtRouteMiddleware((to) => {
  if (import.meta.client) {
    return
  }
  if (to.meta.layout === 'bare') {
    return
  }
  if (to.meta.layout === false) {
    return
  }
  useCurrentUser()
  useSpaces()
  useOpenkbSchema()
  void useAccountMenu()
})
