import { defineNitroPlugin } from 'nitropack/runtime'
import { pageContentSecurityPolicy } from '../utils/files'

/** Sends `pageContentSecurityPolicy()` on every page Nuxt renders. */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:response', (response) => {
    response.headers = { ...response.headers, 'content-security-policy': pageContentSecurityPolicy(import.meta.dev) }
  })
})
