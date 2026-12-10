import type { NuxtApp } from '#app'

/**
 * Answers a keyed read from the payload on the server and while hydrating.
 */
function readSharedFromPayload(key: string, nuxtApp: NuxtApp, ctx: { cause: string }) {
  if (nuxtApp.isHydrating) {
    return nuxtApp.payload.data[key]
  }
  if (ctx.cause !== 'initial') {
    return undefined
  }
  if (import.meta.server) {
    return nuxtApp.payload.data[key]
  }
  return nuxtApp.static.data[key]
}

/**
 * Fetch options for a read every chrome component shares under one key.
 *
 * Nuxt runs a keyed fetch again for each component that calls it on the server.
 * With these, one server render fetches it once:
 * - a caller while the read is in flight joins it (`dedupe: 'defer'`);
 * - a later caller on the server reads the answer from the payload.
 *
 * The client keeps Nuxt's defaults: the payload while hydrating, then a
 * `refresh()` fetches and cancels a read in flight, so a refresh after a write
 * never answers pre-write data.
 */
export const SHARED_READ = {
  dedupe: import.meta.server ? 'defer' : 'cancel',
  getCachedData: readSharedFromPayload,
} as const
