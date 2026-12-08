import { defineNitroPlugin } from 'nitropack/runtime'
import { pageContentSecurityPolicy } from '../utils/files'
import { listedAllowedHosts } from '../utils/comark-allowed-html'

/** Sends `pageContentSecurityPolicy()` on every page Nuxt renders. */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:response', async (response) => {
    const policy = pageContentSecurityPolicy(import.meta.dev, await listedAllowedHosts())
    response.headers = { ...response.headers, 'content-security-policy': policy }
  })
})
