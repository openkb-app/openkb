import { computed, type ComputedRef } from 'vue'
import { trustedHosts, type AiOutputMode, type AllowedHtml } from '#shared/utils/comark-tree'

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

/** The modes the schema may name. */
const AI_OUTPUT_MODES: readonly AiOutputMode[] = ['rewrite', 'delete', 'full_trust']

/**
 * Maps a schema value to a mode. A missing or unknown value is `delete`, the
 * strictest mode.
 */
export function aiOutputMode(value: unknown): AiOutputMode {
  return AI_OUTPUT_MODES.find(mode => mode === value) ?? 'delete'
}

/** How those surfaces treat AI output's links: `delete` until the schema names a known mode. */
export function useAiOutputMode(): ComputedRef<AiOutputMode> {
  const { data } = useOpenkbSchema()
  return computed(() => aiOutputMode(data.value?.body?.aiOutput))
}
