import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import type { FieldSpec } from '#shared/entity-fields'
import { fieldsOfExportedFrontmatter, pageMarkdown, projectFields } from './frontmatter'

/** Exposed fields standing in for whatever the `frontmatter` form display exposes. */
const SPECS: FieldSpec[] = [
  { key: 'type', name: 'field_kb_type', multiple: false, reference: false },
  { key: 'description', name: 'field_kb_description', multiple: false, reference: false },
  { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true },
  { key: 'contributors', name: 'field_kb_contributors', multiple: true, reference: true },
  { key: 'tags', name: 'field_kb_tags', multiple: true, reference: true },
]

describe('projectFields', () => {
  it('defaults a missing scalar to null and a missing list to []', () => {
    expect(projectFields(SPECS, {})).toEqual({
      type: null,
      description: null,
      owner: null,
      contributors: [],
      tags: [],
    })
  })

  it('keeps falsy scalars (0, false, empty string) rather than nulling them', () => {
    const specs: FieldSpec[] = [
      { key: 'count', name: 'field_count', multiple: false, reference: false },
      { key: 'flag', name: 'field_flag', multiple: false, reference: false },
      { key: 'note', name: 'field_note', multiple: false, reference: false },
    ]
    expect(projectFields(specs, { count: 0, flag: false, note: '' })).toEqual({
      count: 0,
      flag: false,
      note: '',
    })
  })
})

describe('pageMarkdown', () => {
  it('writes the frontmatter as YAML above the body, in the order of its keys', () => {
    const frontmatter = {
      'type': 'guide',
      'title': 'Getting started',
      'status': 'stable',
      'x-openkb-owner': 'Ada',
      'generated': { 'by': 'human:3', 'at': '1970-01-01T00:16:40Z', 'x-openkb-name': 'Ada' },
      'sources': [{ id: 'example.com', resource: 'https://example.com/x', title: 'example.com' }],
    }
    const markdown = pageMarkdown(frontmatter, 'A claim.:citation{url="https://example.com/x"} {#b-1}')
    const [, yaml, body] = markdown.split(/^---$/m)

    expect(Object.keys(parseYaml(yaml!))).toEqual(['type', 'title', 'status', 'x-openkb-owner', 'generated', 'sources'])
    expect(parseYaml(yaml!)).toEqual({
      'type': 'guide',
      'title': 'Getting started',
      'status': 'stable',
      'x-openkb-owner': 'Ada',
      'generated': { 'by': 'human:3', 'at': '1970-01-01T00:16:40Z', 'x-openkb-name': 'Ada' },
      'sources': [{ id: 'example.com', resource: 'https://example.com/x', title: 'example.com' }],
    })
    expect(body).toBe('\n\nA claim.:citation{url="https://example.com/x"} {#b-1}')
  })

  it('writes the block alone for an empty body', () => {
    const frontmatter = { type: 'Page', title: 'Empty', status: 'stable' }

    expect(pageMarkdown(frontmatter, '')).toBe('---\ntype: Page\ntitle: Empty\nstatus: stable\n---\n')
  })
})

describe('fieldsOfExportedFrontmatter', () => {
  it('takes `x-openkb-<key>` as `<key>`, skips the read-only keys, and keeps `__proto__` a plain key', () => {
    const { fields, skipped } = fieldsOfExportedFrontmatter(JSON.parse('{"x-openkb-owner": "marta", "status": "draft", "x-openkb-origin": "https://kb.example.com", "__proto__": {"polluted": true}}'))
    expect(Object.keys(fields)).toEqual(['owner', '__proto__'])
    expect(fields.owner).toBe('marta')
    expect((fields as { polluted?: boolean }).polluted).toBeUndefined()
    expect(skipped).toEqual(['status', 'x-openkb-origin'])
  })
})
