import { describe, it, expect } from 'vitest'
import { fieldOptions, isSkillPage, optionLabel, toFormModel, type FrontmatterSchema } from './frontmatter-model'
import { createTestI18n } from '~~/test/i18n'

const { t } = createTestI18n().global

/**
 * A schema shaped exactly like `GET /openkb/schema` for the v1 field set
 * (see recipes/openkb_recipe_core): field_kb_type (enum, required), field_kb_description
 * (string_long textarea), field_kb_owner (single user ref), field_kb_contributors
 * (multi user ref), field_kb_tags (multi term ref). Property order is the
 * form-display weight order the backend emits.
 */
const SCHEMA: FrontmatterSchema = {
  properties: {
    type: {
      type: 'string',
      enum: ['article', 'adr', 'guide', 'runbook'],
      'x-enum-labels': { article: 'Article', adr: 'ADR', guide: 'Guide', runbook: 'Runbook' },
      title: 'Type',
      description: 'Document type.',
      'x-widget': { type: 'options_select', settings: {} },
      'x-field-name': 'field_kb_type',
    },
    description: {
      type: 'string',
      title: 'Description',
      description: 'One-paragraph abstract shown in listings and search results.',
      'x-widget': { type: 'string_textarea', settings: { rows: 3, placeholder: 'One-paragraph abstract for listings and search.' } },
      'x-field-name': 'field_kb_description',
    },
    owner: {
      type: 'object',
      properties: { id: { type: 'string' }, label: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
      'x-entity-reference': { entity_type: 'user' },
      title: 'Owner',
      description: 'The user accountable for keeping this page current.',
      'x-widget': { type: 'entity_reference_autocomplete', settings: { match_operator: 'CONTAINS' } },
      'x-field-name': 'field_kb_owner',
    } as FrontmatterSchema['properties'][string],
    contributors: {
      type: 'array',
      items: {
        type: 'object',
        'x-entity-reference': { entity_type: 'user' },
      },
      title: 'Contributors',
      description: 'Users who contributed to this page.',
      'x-widget': { type: 'entity_reference_autocomplete', settings: {} },
      'x-field-name': 'field_kb_contributors',
    },
    tags: {
      type: 'array',
      items: {
        type: 'object',
        'x-entity-reference': { entity_type: 'taxonomy_term', bundles: ['kb_tags'] },
      },
      title: 'Tags',
      description: 'Free tags from the KB tags vocabulary.',
      'x-widget': { type: 'entity_reference_autocomplete_tags', settings: {} },
      'x-field-name': 'field_kb_tags',
    },
  },
  required: ['type'],
}

describe('toFormModel', () => {
  it('preserves schema (form-display weight) order', () => {
    expect(toFormModel(t, SCHEMA).map(f => f.key)).toEqual([
      'type', 'description', 'owner', 'contributors', 'tags',
    ])
  })

  it('carries the JSON:API machine name and drops the field_ prefix on the key', () => {
    const owner = toFormModel(t, SCHEMA).find(f => f.key === 'owner')!
    expect(owner.name).toBe('field_kb_owner')
    expect(owner.key).toBe('owner')
  })

  it('maps a list_string field to a select with value/label options', () => {
    const type = toFormModel(t, SCHEMA).find(f => f.key === 'type')!
    expect(type.widget).toBe('select')
    expect(type.multiple).toBe(false)
    expect(type.options).toEqual([
      { value: 'article', label: 'Article' },
      { value: 'adr', label: 'ADR' },
      { value: 'guide', label: 'Guide' },
      { value: 'runbook', label: 'Runbook' },
    ])
  })

  it('puts an empty choice "Default" first in a select that is not required', () => {
    const skill = {
      type: 'string',
      enum: ['yes', 'no'],
      'x-enum-labels': { yes: 'Yes', no: 'No' },
      'x-field-name': 'field_kb_skill',
    }
    const [field] = toFormModel(t, { properties: { skill } })
    expect(field!.options).toEqual([
      { value: null, label: 'Default' },
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ])
    expect(toFormModel(t, { properties: { skill }, required: ['skill'] })[0]!.options.map(o => o.value)).toEqual(['yes', 'no'])
  })

  it('names what the empty skill choice resolves to for the page\'s type', () => {
    const schema = {
      properties: {
        type: { type: 'string', enum: ['runbook', 'guide'], 'x-skill-defaults': { runbook: true, guide: false } },
        skill: { 'type': 'string', 'enum': ['yes', 'no'], 'x-enum-labels': { yes: 'Yes', no: 'No' }, 'x-field-name': 'field_kb_skill' },
      },
    }
    const emptyChoice = (type: string) => toFormModel(t, schema, key => key === 'type' ? type : null)
      .find(f => f.key === 'skill')!.options[0]!.label
    expect(emptyChoice('runbook')).toBe('Default (yes)')
    expect(emptyChoice('guide')).toBe('Default (no)')
  })

  it('makes a page a skill by its own value, else by its type\'s default', () => {
    const schema = { properties: { type: { type: 'string', enum: ['runbook', 'guide'], 'x-skill-defaults': { runbook: true, guide: false } } } }
    expect(isSkillPage(schema, 'runbook', null)).toBe(true)
    expect(isSkillPage(schema, 'runbook', 'no')).toBe(false)
    expect(isSkillPage(schema, 'guide', undefined)).toBe(false)
    expect(isSkillPage(schema, 'guide', 'yes')).toBe(true)
    expect(isSkillPage(null, 'runbook', null)).toBe(false)
  })

  it('marks a field listed in `required`', () => {
    const model = toFormModel(t, SCHEMA)
    expect(model.find(f => f.key === 'type')!.required).toBe(true)
    expect(model.find(f => f.key === 'description')!.required).toBe(false)
  })

  it('maps a string_long field to a textarea and lifts placeholder + rows hints', () => {
    const description = toFormModel(t, SCHEMA).find(f => f.key === 'description')!
    expect(description.widget).toBe('textarea')
    expect(description.rows).toBe(3)
    expect(description.placeholder).toBe('One-paragraph abstract for listings and search.')
    expect(description.options).toEqual([])
    expect(description.reference).toBeNull()
  })

  it('maps a single entity reference and reads its target from x-entity-reference', () => {
    const owner = toFormModel(t, SCHEMA).find(f => f.key === 'owner')!
    expect(owner.widget).toBe('reference')
    expect(owner.multiple).toBe(false)
    expect(owner.reference).toEqual({ entityType: 'user', bundles: [] })
  })

  it('maps a multi-value reference and reads bundles off the items schema', () => {
    const model = toFormModel(t, SCHEMA)
    const contributors = model.find(f => f.key === 'contributors')!
    expect(contributors.widget).toBe('reference')
    expect(contributors.multiple).toBe(true)
    expect(contributors.reference).toEqual({ entityType: 'user', bundles: [] })

    const tags = model.find(f => f.key === 'tags')!
    expect(tags.multiple).toBe(true)
    expect(tags.reference).toEqual({ entityType: 'taxonomy_term', bundles: ['kb_tags'] })
  })

  it('maps scalar JSON-Schema types to their controls', () => {
    const model = toFormModel(t, {
      properties: {
        count: { type: 'integer', title: 'Count', 'x-widget': { type: 'number' }, 'x-field-name': 'field_count' },
        ratio: { type: 'number', title: 'Ratio', 'x-field-name': 'field_ratio' },
        flag: { type: 'boolean', title: 'Flag', 'x-widget': { type: 'boolean_checkbox' }, 'x-field-name': 'field_flag' },
        note: { type: 'string', title: 'Note', 'x-widget': { type: 'string_textfield' }, 'x-field-name': 'field_note' },
      },
    })
    expect(model.map(f => f.widget)).toEqual(['number', 'number', 'checkbox', 'text'])
  })

  it('falls back to a plain text input for a string with no textarea hint', () => {
    const model = toFormModel(t, {
      properties: { note: { type: 'string', 'x-field-name': 'field_note' } },
    })
    expect(model[0]!.widget).toBe('text')
    expect(model[0]!.label).toBe('note') // no title → key
  })

  it('skips a property with no x-field-name (un-addressable)', () => {
    const model = toFormModel(t, {
      properties: {
        real: { type: 'string', 'x-field-name': 'field_real' },
        ghost: { type: 'string', title: 'Ghost' },
      },
    })
    expect(model.map(f => f.key)).toEqual(['real'])
  })

  it('returns an empty model for an empty or missing schema', () => {
    expect(toFormModel(t, { properties: {} })).toEqual([])
    expect(toFormModel(t, null)).toEqual([])
    expect(toFormModel(t, undefined)).toEqual([])
  })
})

describe('fieldOptions', () => {
  it('lists the options of a select field with their schema labels', () => {
    expect(fieldOptions(t, SCHEMA, 'type')).toEqual([
      { value: 'article', label: 'Article' },
      { value: 'adr', label: 'ADR' },
      { value: 'guide', label: 'Guide' },
      { value: 'runbook', label: 'Runbook' },
    ])
  })

  it('has none for a field that is no select, or no field at all', () => {
    expect(fieldOptions(t, SCHEMA, 'description')).toEqual([])
    expect(fieldOptions(t, SCHEMA, 'missing')).toEqual([])
    expect(fieldOptions(t, {}, 'type')).toEqual([])
  })
})

describe('optionLabel', () => {
  it('labels a value from x-enum-labels', () => {
    expect(optionLabel(t, SCHEMA, 'type', 'adr')).toBe('ADR')
  })

  it('a site builder\'s new value and label reach the label', () => {
    const schema: FrontmatterSchema = {
      properties: {
        type: { ...SCHEMA.properties!.type!, enum: ['policy'], 'x-enum-labels': { policy: 'Company policy' } },
      },
    }
    expect(optionLabel(t, schema, 'type', 'policy')).toBe('Company policy')
  })

  it('falls back to the capitalised value while the schema does not list it', () => {
    expect(optionLabel(t, {}, 'type', 'adr')).toBe('Adr')
  })
})
