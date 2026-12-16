// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import MoveDialog from './MoveDialog.vue'
import { createTestI18n } from '~~/test/i18n'

/**
 * The move dialog in a bare Vue app, with Nuxt UI stubbed down to what it
 * renders. Asserted is how a refused move reads: a published page that needs
 * a space manager is a neutral notice, any other refusal an error.
 */

const fetchMock = vi.fn()

/** A stub component that renders its default slot inside the given tag. */
function passthrough(tag: string) {
  return { setup: (_: unknown, { slots }: { slots: Record<string, (() => unknown) | undefined> }) => () => h(tag, slots.default?.()) }
}

/** Mounts the dialog open, with a target space already picked. */
async function mountOpen() {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({
    render: () => h(MoveDialog, { nid: 9, open: true }),
  })
  app.use(createTestI18n())
  app.component('UModal', {
    props: ['open', 'title', 'description'],
    setup: (_: unknown, { slots }) => () => h('div', [slots.body?.(), slots.footer?.()]),
  })
  app.component('UFormField', passthrough('div'))
  app.component('UAlert', {
    props: ['description', 'color'],
    setup: (props: { description?: string, color?: string }, { attrs }) => () =>
      h('p', { 'data-testid': attrs['data-testid'], 'role': attrs.role, 'data-color': props.color }, props.description),
  })
  app.component('UButton', {
    props: ['loading', 'disabled', 'icon', 'color', 'variant'],
    setup: (props: { disabled?: boolean }, { slots, attrs }) => () =>
      h('button', { 'type': 'button', 'disabled': props.disabled, 'data-testid': attrs['data-testid'], 'onClick': attrs.onClick }, slots.default?.()),
  })
  // Picks the target as soon as it renders.
  app.component('SpacePicker', {
    emits: ['update:modelValue'],
    setup: (_: unknown, { emit }) => {
      emit('update:modelValue', 'target-uuid')
      return () => h('span')
    },
  })
  app.mount(root)
  await flush()
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

/** Lets the submit's promise chain and the render it causes run out. */
const flush = () => new Promise(resolve => setTimeout(resolve))

/** Clicks submit and waits for the request and its render to settle. */
async function submit() {
  byTestId('move-space-submit')!.click()
  await flush()
  await nextTick()
}

beforeEach(() => {
  document.body.innerHTML = ''
  fetchMock.mockReset()
  vi.stubGlobal('csrfFetch', fetchMock)
  vi.stubGlobal('useToast', () => ({ add: vi.fn() }))
  vi.stubGlobal('useSpaceOptions', () => ({ spaces: ref([]), loading: ref(false), failed: ref(false), load: vi.fn() }))
})

describe('MoveDialog — a refused move', () => {
  it('asks for a space manager as a neutral notice, not an error', async () => {
    fetchMock.mockRejectedValue({ statusCode: 403, data: { data: { code: 'manager_required' } } })
    await mountOpen()
    await submit()

    expect(byTestId('move-space-notice')?.textContent).toContain('space manager')
    expect(byTestId('move-space-notice')?.dataset.color).toBe('neutral')
    expect(byTestId('move-space-notice')?.getAttribute('role')).toBe('status')
    expect(byTestId('move-space-error')).toBeNull()
    expect(document.activeElement).toBe(byTestId('move-space-submit'))
  })

  it('shows any other 403 as the error it is', async () => {
    fetchMock.mockRejectedValue({ statusCode: 403 })
    await mountOpen()
    await submit()

    expect(byTestId('move-space-error')?.textContent).toBe('You are not allowed to move this page.')
    expect(byTestId('move-space-error')?.getAttribute('role')).toBe('alert')
    expect(byTestId('move-space-notice')).toBeNull()
  })
})
