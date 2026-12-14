import type { AiOutputMode, AllowedHtml } from '#shared/utils/comark-tree'
import type { PageFileLimitsByField } from '#shared/utils/files'
import type { FrontmatterSchema } from '~/editor/frontmatter-model'

/** `GET /openkb/schema`: the frontmatter fields, the body format and the file limits. */
export interface OpenkbSchema extends FrontmatterSchema {
  body?: { allowedHtml?: AllowedHtml, allowedHosts?: string[], aiOutput?: AiOutputMode }
  files?: PageFileLimitsByField
}

/** The key every surface shares the schema under. */
export const OPENKB_SCHEMA_KEY = 'openkb-schema'

/**
 * The schema, one keyed fetch for every surface. `immediate: false` defers the
 * fetch to the first `execute()`, or to the first surface that fetches at once.
 */
export function useOpenkbSchema(options: { immediate?: boolean } = {}) {
  return useFetch<OpenkbSchema>('/api/openkb/schema', {
    key: OPENKB_SCHEMA_KEY,
    ...SHARED_READ,
    default: (): OpenkbSchema => ({}),
    immediate: options.immediate ?? true,
  })
}
