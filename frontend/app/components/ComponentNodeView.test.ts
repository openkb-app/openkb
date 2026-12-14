// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createTestI18n } from '~~/test/i18n'
import type { Component } from 'vue'

// Test-only components: a widget with a prop of every kind, its title edited
// in place, and a note with only a title.
vi.mock('#okb-comark-components', async (importOriginal) => {
  const original = await importOriginal<{ comarkComponentDeclarations: Record<string, unknown> }>()
  const { comarkPropTypeSchemas } = await import('#shared/utils/comark-prop-types')
  return {
    comarkComponentDeclarations: {
      ...original.comarkComponentDeclarations,
      widget: {
        tag: 'widget',
        props: {
          title: { kind: 'string' },
          size: { kind: 'enum', values: ['small', 'large'], default: 'small' },
          count: { kind: 'number' },
          open: { kind: 'boolean' },
        },
        slot: true,
        propsEditedInPlace: ['title'],
        inline: false,
      },
      memo: {
        tag: 'memo',
        props: {
          title: { kind: 'string' },
          state: { kind: 'enum', values: ['open', 'closed'], default: 'open' },
          due: { kind: 'string' },
        },
        slot: true,
        propsEditedInPlace: ['title', 'state', 'due'],
        inline: false,
      },
      agenda: {
        tag: 'agenda',
        props: {
          when: { kind: 'string', schema: comarkPropTypeSchemas.IsoDate },
          who: { kind: 'string', schema: { 'type': 'string', 'portable-check': { 'openkb:UserRef': {} } } },
        },
        slot: true,
        propsEditedInPlace: ['when', 'who'],
        inline: false,
      },
      // The same props with the labels a `defineComarkComponent()` call gives them.
      gadget: {
        tag: 'gadget',
        label: 'Handy gadget',
        props: {
          size: { kind: 'enum', values: ['small', 'large'], default: 'small', label: 'Dimensions', enumLabels: { small: 'Compact' }, enumIcons: { large: 'i-lucide-maximize' } },
          count: { kind: 'number', label: 'How many' },
        },
        slot: true,
        propsEditedInPlace: [],
        inline: false,
      },
      note: { tag: 'note', bodyHint: 'Why…', props: { title: { kind: 'string' } }, slot: true, propsEditedInPlace: ['title'], inline: false },
    },
  }
})
const fieldMoves = vi.hoisted(() => ({ focusComponentField: vi.fn(), moveCaretIntoComponentBody: vi.fn() }))
vi.mock('~/editor/component-fields', () => fieldMoves)
vi.mock('#okb-comark-vue-components', () => ({
  comarkVueComponents: {
    callout: defineComponent({ setup: (_, { slots }) => () => h('div', { 'data-test': 'callout' }, slots.default?.()) }),
    note: defineComponent({ props: { title: String }, setup: (props, { slots }) => () => h('section', { 'data-test': 'note' }, [h('h3', slots.title?.() ?? props.title), slots.default?.()]) }),
    widget: defineComponent({ props: { title: String }, setup: (props, { slots }) => () => h('section', { 'data-test': 'widget' }, [h('h3', slots.title?.() ?? props.title), slots.default?.()]) }),
    memo: defineComponent({ setup: (_, { slots }) => () => h('section', { 'data-test': 'memo' }, [slots.state?.(), slots.title?.(), slots.due?.(), slots.default?.()]) }),
    agenda: defineComponent({ setup: (_, { slots }) => () => h('section', { 'data-test': 'agenda' }, [slots.when?.(), slots.who?.(), slots.default?.()]) }),
  },
}))
vi.mock('~/composables/useAccountNames', () => ({
  requestAccountName: () => {},
  accountName: (uid: number) => ({ 7: 'Avery Quinn' } as Record<number, string>)[uid],
  accountUnknown: (uid: number) => uid === 99,
}))
vi.mock('~/composables/useMentionSearch', () => ({
  useMentionSearch: () => ({ mentionQuery: ref(''), mentionItems: ref([{ id: 12, label: 'Sam Lee' }]) }),
}))
vi.mock('#okb-comark-editor-parts', async () => {
  const { default: settingsMenu } = await import('./comark/Callout.settings.vue')
  return { comarkEditorParts: { callout: { settingsMenu } } }
})

const { default: ComponentNodeView } = await import('./ComponentNodeView.vue')
const { default: ComponentSettingsMenu } = await import('./ComponentSettingsMenu.vue')
const { comarkComponentDeclarations } = await import('#shared/utils/comark-components')

/** Nuxt UI's select, as a plain select that emits what USelect would. */
const USelect = defineComponent({
  props: { modelValue: String, items: Array },
  emits: ['update:modelValue'],
  setup: (props, { emit, attrs }) => () => h('select', {
    'aria-label': attrs['aria-label'],
    'value': props.modelValue,
    'onChange': (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value),
  }, (props.items as Array<{ label: string, value: string, icon?: string }>).map(item => h('option', { 'value': item.value, 'data-icon': item.icon }, item.label))),
})
/** Nuxt UI's switch, as a checkbox. */
const USwitch = defineComponent({
  props: { modelValue: Boolean },
  emits: ['update:modelValue'],
  setup: (props, { emit }) => () => h('input', { type: 'checkbox', checked: props.modelValue, onChange: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).checked) }),
})
/** Nuxt UI's input, as a plain input. */
const UInput = defineComponent({
  props: { modelValue: [String, Number], type: String },
  emits: ['update:modelValue'],
  setup: (props, { emit }) => () => h('input', { type: props.type, value: props.modelValue, onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value) }),
})
/**
 * Nuxt UI's date field: one input that emits a complete date as a date value,
 * nothing for a partial one, and a segment marked empty while the input is.
 * A trailing ` mm` stands for reka emitting a date while its month segment shows the placeholder.
 */
const UInputDate = defineComponent({
  props: { modelValue: Object, locale: String },
  emits: ['update:modelValue'],
  setup: (props, { emit, attrs }) => {
    const text = ref(props.modelValue?.toString() ?? '')
    return () => h('div', { 'data-locale': props.locale }, [
      h('input', {
        'aria-label': attrs['aria-label'],
        'value': text.value,
        'onInput': (event: Event) => {
          text.value = (event.target as HTMLInputElement).value
          const date = /^\d{4}-\d{2}-\d{2}/.exec(text.value)?.[0]
          emit('update:modelValue', date ? { toString: () => date } : undefined)
        },
      }),
      h('span', { 'data-reka-date-field-segment': 'day', 'data-placeholder': text.value ? undefined : '' }),
      h('span', { 'data-reka-date-field-segment': 'month', 'data-placeholder': !text.value || text.value.endsWith(' mm') ? '' : undefined }),
    ])
  },
})
/** Nuxt UI's input menu: the picked items' labels, and a button per suggestion that picks it. */
const UInputMenu = defineComponent({
  props: { modelValue: Array, items: Array },
  emits: ['update:modelValue'],
  setup: (props, { emit, attrs }) => () => h('div', [
    h('input', { 'aria-label': attrs['aria-label'], 'value': (props.modelValue as Array<{ name: string }>).map(user => user.name).join(', ') }),
    ...(props.items as Array<{ uid: number, name: string }>).map(item => h('button', { 'data-test': `pick-${item.uid}`, 'onClick': () => emit('update:modelValue', [...props.modelValue!, item]) }, item.name)),
  ]),
})
/** Nuxt UI's popover: the trigger, and the content once the trigger is clicked. */
const UPopover = defineComponent({
  setup: (_, { slots }) => {
    const open = ref(false)
    return () => h('div', { onClick: () => { open.value = true } }, [slots.default?.(), open.value ? slots.content?.() : null])
  },
})
const UButton = defineComponent({ setup: (_, { attrs }) => () => h('button', { 'aria-label': attrs['aria-label'] }) })
const UFormField = defineComponent({ props: { label: String }, setup: (props, { slots }) => () => h('label', [props.label, slots.default?.()]) })

/** Mounts a component with the Nuxt UI stand-ins and the injections Tiptap's node view wrapper reads. */
function mount(component: Component, props: Record<string, unknown>): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  createApp({ render: () => h(component, props) })
    .use(createTestI18n())
    .component('USelect', USelect)
    .component('USwitch', USwitch)
    .component('UInput', UInput)
    .component('UInputDate', UInputDate)
    .component('UInputMenu', UInputMenu)
    .component('UPopover', UPopover)
    .component('UButton', UButton)
    .component('UFormField', UFormField)
    .provide('onDragStart', () => {})
    .provide('decorationClasses', '')
    .mount(root)
  return root
}

/** A node view's props for a node of `tag` with `attrs`, at 7 and 10 long; the caret is at `caret`. */
function nodeViewProps(tag: string, attrs: Record<string, unknown>, updateAttributes = vi.fn(), caret = 0) {
  return {
    node: { type: { name: tag }, attrs: { ...attrs, id: 'b-1' }, nodeSize: 10 },
    updateAttributes,
    decorations: [], innerDecorations: {}, selected: false, extension: {}, getPos: () => 7, view: {}, editor: { view: 'the view', state: { selection: { from: caret } } }, deleteNode: () => {}, HTMLAttributes: {},
  }
}

/** Replaces IntersectionObserver with one that reports every observed element as `visible`. */
function stubIntersectionObserver(visible: boolean) {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback([{ isIntersecting: visible, target, time: 0 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver)
    }
    unobserve() {}
    disconnect() {}
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('the default settings menu', () => {
  const declaration = comarkComponentDeclarations.widget!
  const { title: _title, ...menuProps } = declaration.props

  it('is a gear labelled after the component, its form mounted only when opened', async () => {
    const root = mount(ComponentSettingsMenu, { declaration, menuProps, values: {} })
    const gear = root.querySelector('button')!
    expect(gear.getAttribute('aria-label')).toBe('Widget settings')
    expect(root.querySelector('[data-test="component-settings-form"]')).toBeNull()
    gear.click()
    await nextTick()
    expect(root.querySelector('[data-test="component-settings-form"]')).not.toBeNull()
  })

  it('has one field per prop it edits, by kind, and emits each change at once', async () => {
    const change = vi.fn()
    const root = mount(ComponentSettingsMenu, { declaration, menuProps, values: { size: 'large', count: 3, open: true }, onChange: change })
    root.querySelector('button')!.click()
    await nextTick()
    const form = root.querySelector('[data-test="component-settings-form"]')!
    expect([...form.querySelectorAll('label')].map(label => label.firstChild?.textContent)).toEqual(['Size', 'Count', 'Open'])

    const select = form.querySelector('select')!
    expect([...select.options].map(option => option.value)).toEqual(['small', 'large'])
    select.value = 'small'
    select.dispatchEvent(new Event('change'))
    expect(change).toHaveBeenLastCalledWith('size', 'small')

    const number = form.querySelector<HTMLInputElement>('input[type="number"]')!
    expect(number.value).toBe('3')
    number.value = '7'
    number.dispatchEvent(new Event('input'))
    expect(change).toHaveBeenLastCalledWith('count', 7)
    number.value = ''
    number.dispatchEvent(new Event('input'))
    expect(change).toHaveBeenLastCalledWith('count', null)

    const toggle = form.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    toggle.checked = false
    toggle.dispatchEvent(new Event('change'))
    expect(change).toHaveBeenLastCalledWith('open', false)
  })

  it('takes the component, field and enum labels and the enum icons from the declaration', async () => {
    const gadget = comarkComponentDeclarations.gadget!
    const root = mount(ComponentSettingsMenu, { declaration: gadget, menuProps: gadget.props, values: {} })
    expect(root.querySelector('button')!.getAttribute('aria-label')).toBe('Handy gadget settings')
    root.querySelector('button')!.click()
    await nextTick()
    const form = root.querySelector('[data-test="component-settings-form"]')!
    expect([...form.querySelectorAll('label')].map(label => label.firstChild?.textContent)).toEqual(['Dimensions', 'How many'])
    expect([...form.querySelector('select')!.options].map(option => option.textContent)).toEqual(['Compact', 'Large'])
    expect([...form.querySelector('select')!.options].map(option => option.dataset.icon)).toEqual([undefined, 'i-lucide-maximize'])
  })
})

describe('the generic node view', () => {
  it('edits a text prop in place, in the slot of its name, and leaves it out of the menu', async () => {
    stubIntersectionObserver(true)
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('widget', { title: 'Plan', size: 'small' }, updateAttributes))
    const field = root.querySelector<HTMLTextAreaElement>('[data-test="widget"] h3 textarea')!
    expect(field.value).toBe('Plan')
    expect(field.placeholder).toBe('Widget title…')
    field.value = 'Plans'
    field.dispatchEvent(new Event('input'))
    expect(updateAttributes).toHaveBeenCalledWith({ title: 'Plans' })

    await vi.waitFor(() => expect(root.querySelector('[data-test="component-settings"]')).not.toBeNull())
    root.querySelector<HTMLButtonElement>('[data-test="component-settings"] button')!.click()
    await nextTick()
    const labels = [...root.querySelectorAll('[data-test="component-settings-form"] label')].map(label => label.firstChild?.textContent)
    expect(labels).toEqual(['Size', 'Count', 'Open'])
  })

  it('gives a component with no prop left for the menu no gear', async () => {
    stubIntersectionObserver(true)
    const root = mount(ComponentNodeView, nodeViewProps('note', { title: '' }))
    await nextTick()
    expect(root.querySelector<HTMLTextAreaElement>('[data-test="note"] h3 textarea')!.placeholder).toBe('Note title…')
    expect(root.querySelector('[data-test="component-settings"]')).toBeNull()
  })

  it('gives the body the hint of a component that declares one, and a callout\'s empty body none', async () => {
    const note = mount(ComponentNodeView, nodeViewProps('note', { title: '' }))
    const callout = mount(ComponentNodeView, nodeViewProps('callout', { type: 'info' }))
    await nextTick()
    expect(note.querySelector<HTMLElement>('[data-okb-body]')!.style.getPropertyValue('--okb-body-hint')).toBe('"Why…"')
    expect(callout.querySelector<HTMLElement>('[data-okb-body]')!.style.getPropertyValue('--okb-body-hint')).toBe('none')
  })

  it('marks the component that holds the caret, so its empty body shows only then', async () => {
    const outside = mount(ComponentNodeView, nodeViewProps('note', { title: '' }, vi.fn(), 3))
    const before = mount(ComponentNodeView, nodeViewProps('note', { title: '' }, vi.fn(), 7))
    const inside = mount(ComponentNodeView, nodeViewProps('note', { title: '' }, vi.fn(), 9))
    await nextTick()
    expect(outside.querySelector('.okb-caret-inside')).toBeNull()
    expect(before.querySelector('.okb-caret-inside')).toBeNull()
    expect(inside.querySelector('.okb-caret-inside')).not.toBeNull()
  })

  it('renders a component\'s own settings menu, and mounts none outside the viewport', async () => {
    stubIntersectionObserver(false)
    const outside = mount(ComponentNodeView, nodeViewProps('callout', { type: 'warning' }))
    await nextTick()
    expect(outside.querySelector('[data-test="callout"]')).not.toBeNull()
    expect(outside.querySelector('[data-test="component-controls"]')).toBeNull()

    stubIntersectionObserver(true)
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('callout', { type: 'warning' }, updateAttributes))
    await vi.waitFor(() => expect(root.querySelector('[data-test="component-controls"]')).not.toBeNull())
    expect(root.querySelector('[data-test="component-settings"]')).toBeNull()
    const select = root.querySelector('select')!
    expect(select.getAttribute('aria-label')).toBe('Callout type')
    expect([...select.options].map(option => [option.value, option.textContent])).toEqual([
      ['danger', 'Danger'], ['info', 'Info'], ['success', 'Success'], ['warning', 'Warning'],
    ])
    select.value = 'success'
    select.dispatchEvent(new Event('change'))
    expect(updateAttributes).toHaveBeenCalledWith({ type: 'success' })
  })
})

describe('the fields edited in place', () => {
  /**
   * Presses `key` on the field of `name`, or on its part matching `part`;
   * returns whether the field kept the key's default.
   */
  function pressOnField(root: HTMLElement, name: string, key: string, { shiftKey = false, part = '' } = {}): boolean {
    const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
    root.querySelector(`[data-okb-field="${name}"] ${part}`.trim())!.dispatchEvent(event)
    return !event.defaultPrevented
  }

  afterEach(() => {
    fieldMoves.focusComponentField.mockClear()
    fieldMoves.moveCaretIntoComponentBody.mockClear()
  })

  it('give an enum a select of its values, named after the prop, and leave no gear', async () => {
    stubIntersectionObserver(true)
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('memo', { title: 'Plan', state: 'open', due: '' }, updateAttributes))
    await nextTick()
    const select = root.querySelector<HTMLSelectElement>('[data-test="memo"] select')!
    expect(select.getAttribute('aria-label')).toBe('Memo state')
    expect([...select.options].map(option => [option.value, option.textContent?.trim()])).toEqual([['open', 'Open'], ['closed', 'Closed']])
    select.value = 'closed'
    select.dispatchEvent(new Event('change'))
    expect(updateAttributes).toHaveBeenCalledWith({ state: 'closed' })
    expect(root.querySelector<HTMLInputElement>('[data-okb-field="due"]')!.getAttribute('aria-label')).toBe('Memo due')
    expect(root.querySelector('[data-test="component-settings"]')).toBeNull()
  })

  it('walk with Tab and Shift+Tab in prop order, Tab past the last one into the body', () => {
    const root = mount(ComponentNodeView, nodeViewProps('memo', { title: 'Plan', state: 'open', due: '' }))
    expect(pressOnField(root, 'title', 'Tab')).toBe(false)
    expect(fieldMoves.focusComponentField).toHaveBeenLastCalledWith('the view', 7, 'state')
    pressOnField(root, 'state', 'Tab')
    expect(fieldMoves.focusComponentField).toHaveBeenLastCalledWith('the view', 7, 'due')
    pressOnField(root, 'due', 'Tab', { shiftKey: true })
    expect(fieldMoves.focusComponentField).toHaveBeenLastCalledWith('the view', 7, 'state')
    pressOnField(root, 'due', 'Tab')
    expect(fieldMoves.moveCaretIntoComponentBody).toHaveBeenCalledTimes(1)
    expect(pressOnField(root, 'title', 'Tab', { shiftKey: true })).toBe(true)
  })

  /** Types the text into a date field, then moves the focus out of it, as Tab or Esc does. */
  async function typeAndLeave(field: HTMLInputElement, text: string): Promise<void> {
    field.value = text
    field.dispatchEvent(new Event('input'))
    await nextTick()
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await nextTick()
  }

  it('give a date a date field that stores a complete date as the focus leaves it', async () => {
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: '2026-11-17', who: null }, updateAttributes))
    await nextTick()
    const field = root.querySelector<HTMLInputElement>('[data-okb-field="when"] input')!
    expect(field.getAttribute('aria-label')).toBe('Agenda when')
    expect(field.value).toBe('2026-11-17')
    field.value = '2026-12-01'
    field.dispatchEvent(new Event('input'))
    await nextTick()
    expect(updateAttributes).not.toHaveBeenCalled()
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    expect(updateAttributes).toHaveBeenCalledWith({ when: '2026-12-01' })
  })

  it('give a date field no half-typed date to store', async () => {
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: '2026-11-20', who: null }, updateAttributes))
    await nextTick()
    const field = root.querySelector<HTMLInputElement>('[data-okb-field="when"] input')!
    await typeAndLeave(field, '2026-1')
    // One Backspace in the year: 2026 reads as the year 202.
    await typeAndLeave(field, '0202-11-20')
    // One Backspace in the month: reka reports January while the month shows its placeholder.
    await typeAndLeave(field, '2026-01-20 mm')
    // 02 31 2026, typed digit by digit, ends in the year 6.
    await typeAndLeave(field, '0006-02-03')
    expect(updateAttributes).not.toHaveBeenCalled()
  })

  it('give a date field the reader\'s locale, and remove the date once the field is cleared', async () => {
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: '2026-11-17', who: null }, updateAttributes))
    await nextTick()
    expect(root.querySelector('[data-okb-field="when"] [data-locale]')!.getAttribute('data-locale')).toBe(navigator.language)
    const field = root.querySelector<HTMLInputElement>('[data-okb-field="when"] input')!
    await typeAndLeave(field, '')
    expect(updateAttributes).toHaveBeenCalledWith({ when: null })
  })

  it('give a user list a picker that shows the names and stores uids', async () => {
    const updateAttributes = vi.fn()
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: null, who: '7' }, updateAttributes))
    await nextTick()
    const field = root.querySelector<HTMLInputElement>('[data-okb-field="who"] input')!
    expect(field.getAttribute('aria-label')).toBe('Agenda who')
    expect(field.value).toBe('Avery Quinn')
    root.querySelector<HTMLButtonElement>('[data-test="pick-12"]')!.click()
    expect(updateAttributes).toHaveBeenCalledWith({ who: '7, 12' })
  })

  it('show a deleted user as unknown and a uid still asked for as the uid', async () => {
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: null, who: '7, 99, 42' }))
    await nextTick()
    const field = root.querySelector<HTMLInputElement>('[data-okb-field="who"] input')!
    expect(field.value).toBe('Avery Quinn, Unknown user, 42')
  })

  it('walk a composite field by the keys of its parts, and let Enter pick in an open list', () => {
    const root = mount(ComponentNodeView, nodeViewProps('agenda', { when: null, who: null }))
    expect(pressOnField(root, 'when', 'Tab', { part: 'input' })).toBe(false)
    expect(fieldMoves.focusComponentField).toHaveBeenLastCalledWith('the view', 7, 'who')
    const who = root.querySelector<HTMLInputElement>('[data-okb-field="who"] input')!
    who.setAttribute('aria-expanded', 'true')
    expect(pressOnField(root, 'who', 'Enter', { part: 'input' })).toBe(true)
    expect(fieldMoves.moveCaretIntoComponentBody).not.toHaveBeenCalled()
    who.setAttribute('aria-expanded', 'false')
    expect(pressOnField(root, 'who', 'Enter', { part: 'input' })).toBe(false)
    expect(fieldMoves.moveCaretIntoComponentBody).toHaveBeenCalledTimes(1)
  })

  it('go to the body on Enter and Esc', () => {
    const root = mount(ComponentNodeView, nodeViewProps('memo', { title: 'Plan', state: 'open', due: '' }))
    expect(pressOnField(root, 'title', 'Enter')).toBe(false)
    expect(pressOnField(root, 'state', 'Escape')).toBe(false)
    expect(fieldMoves.moveCaretIntoComponentBody).toHaveBeenCalledTimes(2)
    expect(fieldMoves.moveCaretIntoComponentBody).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'the view' }), 7)
    expect(pressOnField(root, 'title', 'a')).toBe(true)
  })
})
