// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Suspense, computed, createApp, h, nextTick, ref, shallowRef, watch } from 'vue'
import type { AiOutputMode } from '#shared/utils/comark-tree'
import AnswerMarkdown from './AnswerMarkdown.vue'

// Native tags only: the answers here mount no comark component.
vi.mock('~/comark/components', async () => {
  const { HTML_ELEMENTS } = await import('#shared/utils/comark-tree')
  return { comarkComponents: Object.fromEntries([...HTML_ELEMENTS].map(tag => [tag, tag])) }
})

/** The mode the site's settings give AI output. */
const aiOutput = ref<AiOutputMode>('rewrite')

beforeEach(() => {
  // Nuxt auto-imports the component uses.
  vi.stubGlobal('shallowRef', shallowRef)
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('useAllowedHtml', () => computed(() => undefined))
  vi.stubGlobal('useTrustedHosts', () => computed(() => ['kb.example.com']))
  vi.stubGlobal('useAiOutputMode', () => computed(() => aiOutput.value))
  aiOutput.value = 'rewrite'
  vi.stubGlobal('$fetch', vi.fn())
})

/** Mounts an answer; the returned props drive it like the chat panel does. */
function mount(text: string, streaming: boolean) {
  const props = ref({ text, streaming })
  const root = document.createElement('div')
  // `MarkdownDocument` sets up async; Nuxt's app root is the Suspense for it.
  createApp({ render: () => h(Suspense, null, () => h(AnswerMarkdown, props.value)) }).mount(root)
  return { root, props }
}

/** Waits for the async parse to render `text`. */
async function rendered(root: HTMLElement, text: string) {
  await vi.waitFor(() => expect(root.textContent).toContain(text))
  await nextTick()
  return root.textContent
}

describe('AnswerMarkdown', () => {
  const NESTED = 'Some **b***i* text.'

  /** A finished `NESTED`: its marks as elements, no marker left as text. */
  function expectFinished(root: HTMLElement) {
    expect(root.querySelector('strong')?.textContent).toBe('b')
    expect(root.querySelector('em')?.textContent).toBe('i')
    expect(root.textContent).not.toContain('*')
  }

  it('renders a finished answer without the streaming repair', async () => {
    const { root } = mount(NESTED, false)
    await rendered(root, 'text.')
    expectFinished(root)
  })

  it('re-parses without the repair once the stream is done', async () => {
    const { root, props } = mount(NESTED, true)
    await rendered(root, 'text.')
    props.value = { text: `${NESTED} Done.`, streaming: false }
    await rendered(root, 'Done.')
    expectFinished(root)
  })

  it('re-parses when only the streaming flag flips', async () => {
    const finished = mount(NESTED, false).root
    await rendered(finished, 'text.')
    // The last chunk arrives before the status flips.
    const { root, props } = mount(NESTED, true)
    await rendered(root, 'text.')
    props.value = { text: NESTED, streaming: false }
    await vi.waitFor(() => expect(root.innerHTML).toBe(finished.innerHTML))
    expectFinished(root)
  })

  it('shows a link to an untrusted host as its words and URL, and keeps a trusted one', async () => {
    const { root } = mount('[Docs](https://kb.example.com/docs) and [this](https://e.example/?q=secret) text.', false)
    await rendered(root, 'text.')
    expect([...root.querySelectorAll('a')].map(a => a.getAttribute('href'))).toEqual(['https://kb.example.com/docs'])
    expect(root.textContent).toContain('this (https://e.example/?q=secret)')
  })

  it('shows a link to an untrusted host as its words only when the site deletes links', async () => {
    aiOutput.value = 'delete'
    const { root } = mount('See [this](https://e.example/?q=secret) text.', false)
    await rendered(root, 'text.')
    expect(root.querySelector('a')).toBeNull()
    expect(root.textContent).toContain('See this text.')
  })

  it('renders links as a page does in full trust', async () => {
    aiOutput.value = 'full_trust'
    const { root } = mount('See [this](https://e.example/x) and ![logo](https://kb.example.com/l.png) text.', false)
    await rendered(root, 'text.')
    expect(root.querySelector('a')?.getAttribute('rel')).toBe('external noopener noreferrer nofollow')
    expect(root.querySelector('img')?.getAttribute('src')).toBe('https://kb.example.com/l.png')
  })

  it('shows no HTML comment', async () => {
    const { root } = mount('<!-- block note -->\n\nShown <!-- inline note --> text.\n', false)
    expect(await rendered(root, 'text.')).not.toContain('note')
  })
})
