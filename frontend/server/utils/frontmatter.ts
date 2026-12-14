/**
 * The frontmatter of OpenKB Markdown: OKF keys (Open Knowledge Format,
 * https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md, §4.1, §5).
 *
 * Drupal builds the keys that are the same for every reader and sends them as
 * the CE page's `frontmatter` prop (`\Drupal\openkb_workflow\OkfFrontmatter`);
 * ./okf-sources.ts adds `sources`. This file writes the block and reads an
 * exported one back.
 */
import { stringify as stringifyYaml } from 'yaml'
import type { FieldSpec, FieldValues } from '#shared/entity-fields'
import { OKF_ORIGIN_KEY } from './okf-bundle'

/** The prefix of OpenKB's own frontmatter keys. */
const OKF_EXTENSION_PREFIX = 'x-openkb-'

/** Exported keys no write sets: status, trust, citations, the source site. */
const READ_ONLY_KEYS = new Set(['status', 'generated', 'verified', 'sources', OKF_ORIGIN_KEY])

/**
 * The exposed fields of a node, in form-display order. Missing values default
 * to `null` / `[]`: this is the structured `frontmatter` the MCP tools answer,
 * keyed as `updateFields` takes them.
 */
export function projectFields(
  specs: FieldSpec[],
  values: FieldValues,
): Record<string, unknown> {
  const projected: Record<string, unknown> = {}
  for (const spec of specs) {
    const value = values[spec.key]
    projected[spec.key] = value ?? (spec.multiple ? [] : null)
  }
  return projected
}

/**
 * The fields of an exported frontmatter block, keyed as `updateFields` takes them.
 *
 * - `x-openkb-<key>` is `<key>`.
 * - The read-only keys are left out and returned as `skipped`.
 */
export function fieldsOfExportedFrontmatter(frontmatter: Record<string, unknown>): { fields: Record<string, unknown>, skipped: string[] } {
  const fields: Record<string, unknown> = Object.create(null)
  const skipped: string[] = []
  for (const [key, value] of Object.entries(frontmatter)) {
    if (READ_ONLY_KEYS.has(key)) {
      skipped.push(key)
      continue
    }
    fields[key.startsWith(OKF_EXTENSION_PREFIX) ? key.slice(OKF_EXTENSION_PREFIX.length) : key] = value
  }
  return { fields, skipped }
}

/** Writes the frontmatter as a YAML block above the body. */
export function pageMarkdown(frontmatter: Record<string, unknown>, body: string): string {
  const yaml = stringifyYaml(frontmatter).replace(/\n$/, '')
  return `---\n${yaml}\n---\n${body ? `\n${body}` : ''}`
}
