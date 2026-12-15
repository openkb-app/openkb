// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, h, ref } from 'vue'
import { createTestI18n } from '~~/test/i18n'
import type { AgentTextState } from '#shared/page-blocks'
import AgentTextBadge from './AgentTextBadge.vue'
import PageMetaStrip from './PageMetaStrip.vue'

const RAW_HREF = '/api/kb/general/getting-started.md'

interface Copies { published: number, publishedHref?: string, plain: [string, string][] }

/**
 * The strip in a bare Vue app, with the two copy composables and `useKbNow`
 * stubbed — what is under test is which act each mode offers, not how a badge
 * or an icon renders.
 */
function mount(props: {
  typeLabel?: string
  rawHref?: string
  workingCopy?: () => Promise<string>
  editable?: boolean
  skill?: boolean
  agentText?: AgentTextState
}) {
  const copies: Copies = { published: 0, plain: [] }
  const edited: string[] = []
  vi.stubGlobal('useKbNow', () => ref(Date.now()))
  vi.stubGlobal('useCopyMarkdown', (href: () => string | undefined) => ({
    copy: () => {
      copies.published++
      copies.publishedHref = href()
    },
    copying: ref(false),
  }))
  vi.stubGlobal('useCopyText', () => ({
    copy: (text: string, label: string) => { copies.plain.push([text, label]) },
  }))

  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({
    render: () => h(PageMetaStrip, { ...props, onEditField: (key: string) => edited.push(key) }),
  })
  // Render functions, not templates: the suite runs against Vue's runtime
  // build, which carries no template compiler.
  app.use(createTestI18n())
  app.component('UIcon', { props: ['name'], render: () => h('span') })
  app.component('UBadge', {
    props: ['as', 'color', 'variant', 'size'],
    setup: (props, { slots, attrs }) => () =>
      h(props.as ?? 'span', { ...attrs, 'data-size': props.size, 'data-color': props.color }, slots.default?.()),
  })
  app.component('ViewAgentTextBadge', AgentTextBadge)
  app.mount(root)
  return { root, copies, edited }
}

afterEach(() => { vi.unstubAllGlobals() })

/**
 * Read mode links the published page as OKF Markdown and copies the same
 * text; edit mode has no
 * address for the document being edited, so it hands out the editor's own
 * markdown and leaves the link out.
 */
describe('the page meta strip', () => {
  it('links and copies the OKF markdown, reading a published page', async () => {
    const { root, copies } = mount({ typeLabel: 'Guide', rawHref: RAW_HREF })

    expect(root.querySelector('a[href="/api/kb/general/getting-started.okf.md"]')).not.toBeNull()

    const copy = root.querySelector<HTMLButtonElement>('[data-testid="copy-as-markdown"]')!
    expect(copy.getAttribute('aria-label')).toBe('Copy as Markdown')
    copy.click()
    expect(copies.published).toBe(1)
    expect(copies.publishedHref).toBe('/api/kb/general/getting-started.okf.md')
    expect(copies.plain).toEqual([])
  })

  it('copies the working copy and hides the .md link, editing', async () => {
    const { root, copies } = mount({
      typeLabel: 'Guide',
      rawHref: RAW_HREF,
      workingCopy: async () => 'The body as it stands.',
    })

    expect(root.querySelector('a[href*="getting-started"]')).toBeNull()

    const copy = root.querySelector<HTMLButtonElement>('[data-testid="copy-as-markdown"]')!
    expect(copy.getAttribute('aria-label')).toBe('Copy the working copy as Markdown')
    copy.click()
    await vi.waitFor(() => expect(copies.plain).toEqual([['The body as it stands.', 'Working copy']]))
    expect(copies.published).toBe(0)
  })

  it('renders the type pill at the size the row is laid out for', () => {
    const { root } = mount({ typeLabel: 'Guide' })

    expect(root.querySelector('[data-size]')?.getAttribute('data-size')).toBe('sm')
  })

  it('leaves the type pill inert while reading', () => {
    const { root, edited } = mount({ typeLabel: 'Guide', rawHref: RAW_HREF })

    const pill = root.querySelector<HTMLElement>('[data-testid="page-type-pill"]')!
    expect(pill.tagName).toBe('SPAN')
    pill.click()
    expect(edited).toEqual([])
  })

  it('makes the type pill a button that asks for its field, editing', () => {
    const { root, edited } = mount({ typeLabel: 'Guide', editable: true })

    const pill = root.querySelector<HTMLButtonElement>('[data-testid="page-type-pill"]')!
    expect(pill.tagName).toBe('BUTTON')
    expect(pill.getAttribute('aria-label')).toBe('Edit the page type: Guide')
    pill.click()
    expect(edited).toEqual(['type'])
  })

  it('says a page is provided to agents as a skill', () => {
    const { root } = mount({ typeLabel: 'Runbook', skill: true })

    expect(root.querySelector('[data-testid="skill-badge"]')?.textContent?.trim()).toBe('Agent skill')
  })

  it('shows no skill badge for a page that is no skill', () => {
    const { root } = mount({ typeLabel: 'Guide', skill: false })

    expect(root.querySelector('[data-testid="skill-badge"]')).toBeNull()
  })

  it.each([
    ['mixed', 'Contains agent text not reviewed by a person'],
    ['all', 'Agent-written page, not reviewed by a person'],
  ] as const)('says a %s page holds unreviewed agent text', (agentText, title) => {
    const { root } = mount({ typeLabel: 'Guide', agentText })

    const badge = root.querySelector<HTMLElement>('[data-testid="agent-text-badge"]')!
    expect(badge.textContent?.trim()).toBe('Agent text')
    expect(badge.title).toBe(title)
    expect(badge.dataset.color).toBe('warning')
  })

  it.each(['none', undefined] as const)('shows no agent text badge for %s', (agentText) => {
    const { root } = mount({ typeLabel: 'Guide', agentText })

    expect(root.querySelector('[data-testid="agent-text-badge"]')).toBeNull()
  })
})
