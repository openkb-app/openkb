import { defineEventHandler, getQuery } from 'h3'
import { DrupalJsonApiParams } from 'drupal-jsonapi-params'
import { drupalFetch } from '../../utils/drupal'
import { SPACE_TYPE, type KbRecentPage } from '#shared/utils/kb-spaces'

/**
 * The most recently changed pages the session may read, newest first.
 *
 *   GET /api/kb/recent[?space=<uuid>]  →  [ { id, path, title, space, changed }, … ]
 *
 * One JSON:API request. `space` narrows it to one space, for the space landing.
 */
const RECENT_LIMIT = 8

interface KbPageResource {
  id: string
  attributes: { title: string, path: { alias: string } | null, changed: string }
  relationships?: { field_kb_space?: { data?: { id: string } | null } }
}

interface SpaceResource {
  type: string
  id: string
  attributes: { label: string }
}

export default defineEventHandler(async (event): Promise<KbRecentPage[]> => {
  const params = new DrupalJsonApiParams()
    .addFields('node--kb_page', ['title', 'path', 'field_kb_space', 'changed'])
    .addFields(SPACE_TYPE, ['label'])
    .addInclude(['field_kb_space'])
    .addSort('changed', 'DESC')
    .addSort('drupal_internal__nid', 'DESC')
    .addPageLimit(RECENT_LIMIT)
  const space = getQuery(event).space
  if (typeof space === 'string' && space) {
    params.addFilter('field_kb_space.id', space)
  }

  const document = await drupalFetch<{ data?: KbPageResource[], included?: SpaceResource[] }>(
    event,
    `/jsonapi/node/kb_page?${params.getQueryString({ encodeValuesOnly: true })}`,
  )
  const spaces = new Map((document.included ?? [])
    .filter(resource => resource.type === SPACE_TYPE)
    .map(resource => [resource.id, { id: resource.id, name: resource.attributes.label }]))

  return (document.data ?? []).map((node) => {
    const ref = node.relationships?.field_kb_space?.data
    return {
      id: node.id,
      title: node.attributes.title,
      path: node.attributes.path?.alias ?? '',
      space: ref ? spaces.get(ref.id) ?? null : null,
      changed: Date.parse(node.attributes.changed) || 0,
    }
  })
})
