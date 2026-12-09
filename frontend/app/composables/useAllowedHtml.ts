import { computed, type ComputedRef } from 'vue'
import { trustedHosts, type AllowedHtml } from '#shared/utils/comark-tree'

/**
 * The list for the surfaces that parse in the browser — a chat answer, a search
 * summary. The read page needs none of it: its tree is filtered on the server.
 */
export function useAllowedHtml(): ComputedRef<AllowedHtml | undefined> {
  const { data } = useOpenkbSchema()
  return computed(() => data.value?.body?.allowedHtml)
}

/** The hosts those surfaces trust: the site's list, the app's and Drupal's. */
export function useTrustedHosts(): ComputedRef<string[]> {
  const { data } = useOpenkbSchema()
  const own = [useRequestURL().href, useRuntimeConfig().public.drupalBaseUrl as string | undefined]
  return computed(() => trustedHosts(data.value?.body?.allowedHosts, own))
}
