import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import type { FieldSpec } from '#shared/entity-fields'
import { NO_ACTOR_NAMES, type ActorNames, type BlockMetaMap } from '#shared/page-blocks'
import { fieldsOfExportedFrontmatter, pageFrontmatter, pageMarkdown, projectFields } from './frontmatter'

const AGENT = '7a1d6c1e-2222-4222-8222-222222222222'

/**
 * Exposed fields standing in for whatever the `frontmatter` form display
 * exposes: the builder never names a field itself.
 */
const SPECS: FieldSpec[] = [
  { key: 'type', name: 'field_kb_type', multiple: false, reference: false },
  { key: 'description', name: 'field_kb_description', multiple: false, reference: false },
  { key: 'owner', name: 'field_kb_owner', multiple: false, reference: true },
  { key: 'contributors', name: 'field_kb_contributors', multiple: true, reference: true },
  { key: 'tags', name: 'field_kb_tags', multiple: true, reference: true },
]

/** The descriptive keys of a page without a sidecar record, changed time or citations. */
function descriptiveKeys(title: string, fields: Record<string, unknown>, moderationState: string | null) {
  return pageFrontmatter({ title, fields, moderationState, blockMeta: {}, names: NO_ACTOR_NAMES, changed: null, sources: [] })
}

/** The trust keys of a page's frontmatter. */
function trustKeys(blockMeta: BlockMetaMap, names: ActorNames, changed: number | null) {
  const { generated, verified } = pageFrontmatter({ title: 'Notes', fields: {}, moderationState: null, blockMeta, names, changed, sources: [] })
  return {
    ...(generated ? { generated } : {}),
    ...(verified ? { verified } : {}),
  }
}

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

describe('pageFrontmatter: the descriptive keys', () => {
  it('maps the fields to OKF keys, references to their labels, the rest to extension keys', () => {
    const fields = projectFields(SPECS, {
      type: 'guide',
      description: 'How to start.',
      owner: { id: 'u-1', label: 'Ada' },
      contributors: [{ id: 'u-2', label: 'Bo' }],
      tags: [{ id: 't-1', label: 'onboarding' }, { id: 't-2', label: 'basics' }],
    })

    expect(descriptiveKeys('Getting started', fields, 'published')).toEqual({
      'type': 'guide',
      'title': 'Getting started',
      'description': 'How to start.',
      'tags': ['onboarding', 'basics'],
      'status': 'stable',
      'x-openkb-owner': 'Ada',
      'x-openkb-contributors': ['Bo'],
    })
  })

  it('falls back to a type, and leaves empty fields out', () => {
    expect(descriptiveKeys('Notes', projectFields(SPECS, { description: '' }), 'archived')).toEqual({
      type: 'Page',
      title: 'Notes',
      status: 'deprecated',
    })
  })

  it('writes a reference by its id until its label resolves', () => {
    const fields = projectFields(SPECS, {
      owner: { id: 'u-1', label: '' },
      tags: [{ id: 't-1', label: '' }, { id: '', label: '' }],
    })

    expect(descriptiveKeys('Notes', fields, null)).toEqual({
      'type': 'Page',
      'title': 'Notes',
      'tags': ['t-1'],
      'status': 'stable',
      'x-openkb-owner': 'u-1',
    })
  })

  it('reads a draft as draft', () => {
    expect(descriptiveKeys('Notes', {}, 'draft')).toMatchObject({ status: 'draft' })
  })
})

describe('pageFrontmatter: trust', () => {
  const names = { users: { 3: 'Ada', 4: 'Bo' }, agents: { [AGENT]: 'Claude Code' } }

  it('rolls the latest contribution up to generated, and current sign-offs up to verified', () => {
    const meta: BlockMetaMap = {
      'b-1': {
        'contributors': [{ uid: 3, agent: null, lastEdit: 1000 }],
        'review:peer': { uid: 4, at: 1100, vid: 1 },
      },
      'b-2': {
        'contributors': [{ uid: 3, agent: AGENT, lastEdit: 2000 }],
        'review:agent': { uid: 3, at: 2100, vid: 2 },
        'review:peer': { uid: 4, at: 2200, vid: 2 },
      },
    }

    expect(trustKeys(meta, names, null)).toEqual({
      generated: { 'by': 'claude-code/unknown', 'at': '1970-01-01T00:33:20Z', 'x-openkb-name': 'Ada via Claude Code' },
      verified: [
        { 'by': 'human:3', 'at': '1970-01-01T00:35:00Z', 'x-openkb-name': 'Ada' },
        { 'by': 'human:4', 'at': '1970-01-01T00:36:40Z', 'x-openkb-name': 'Bo' },
      ],
    })
  })

  it('leaves out sign-offs older than the last change, and keeps one made at the same second (OKF §5.3)', () => {
    const meta: BlockMetaMap = {
      'b-1': { 'contributors': [{ uid: 3, agent: null, lastEdit: 5000 }], 'review:agent': { uid: 3, at: 5000, vid: 2 } },
      'b-2': { 'contributors': [{ uid: 3, agent: null, lastEdit: 1000 }], 'review:peer': { uid: 4, at: 1100, vid: 1 } },
    }

    expect(trustKeys(meta, NO_ACTOR_NAMES, null)).toEqual({
      generated: { by: 'human:3', at: '1970-01-01T01:23:20Z' },
      verified: [{ by: 'human:3', at: '1970-01-01T01:23:20Z' }],
    })
  })

  it('names a write without an account as a process, not a person', () => {
    const meta: BlockMetaMap = { 'b-1': { contributors: [{ uid: 0, agent: null, lastEdit: 1000 }] } }

    expect(trustKeys(meta, NO_ACTOR_NAMES, null)).toEqual({
      generated: { by: 'process:openkb', at: '1970-01-01T00:16:40Z' },
    })
  })

  it('counts no removed block, and writes nothing for a page without a record or a changed time', () => {
    const meta: BlockMetaMap = {
      'b-1': { deleted: true, contributors: [{ uid: 3, agent: null, lastEdit: 9000 }] },
    }

    expect(trustKeys(meta, NO_ACTOR_NAMES, null)).toEqual({})
  })

  it('takes the changed time for a page without a sidecar record, by the process', () => {
    expect(trustKeys({}, NO_ACTOR_NAMES, 1000)).toEqual({
      generated: { by: 'process:openkb', at: '1970-01-01T00:16:40Z' },
    })
  })
})

describe('pageMarkdown', () => {
  it('writes the frontmatter as YAML above the body, OKF keys first, then trust and sources', () => {
    const frontmatter = pageFrontmatter({
      title: 'Getting started',
      fields: projectFields(SPECS, { type: 'guide', owner: { id: 'u-1', label: 'Ada' } }),
      moderationState: 'published',
      blockMeta: { 'b-1': { contributors: [{ uid: 3, agent: null, lastEdit: 1000 }] } },
      names: { users: { 3: 'Ada' }, agents: {} },
      changed: 900,
      sources: [{ id: 'example.com', resource: 'https://example.com/x', title: 'example.com' }],
    })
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

  it('writes no empty key, and the block alone for an empty body', () => {
    const frontmatter = pageFrontmatter({
      title: 'Empty',
      fields: projectFields(SPECS, {}),
      moderationState: null,
      blockMeta: {},
      names: NO_ACTOR_NAMES,
      changed: null,
      sources: [],
    })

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
