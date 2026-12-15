// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { createApp, h, nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import { createTestI18n } from '~~/test/i18n'
import type { BlockByline } from '#shared/page-blocks'
import BlockMargin from './BlockMargin.vue'

const PERSON_BYLINE: BlockByline = {
  contributors: [{ uid: 3, agent: null, lastEdit: 100, name: 'editor1', via: null }],
  pending: [],
  review: {},
}

const AGENT_BYLINE: BlockByline = {
  contributors: [{ uid: 3, agent: 'c1a0de00-0000-4000-8000-000000000001', lastEdit: 100, name: 'editor1', via: 'AI assistant' }],
  pending: ['agent'],
  review: {},
}

/** A read body of two blocks, or the given ones, with the margin mounted over it. */
async function mount(unreviewed: string[], html = '<p id="b-1">One.</p><p id="b-2">Two.</p>') {
  const body = document.createElement('div')
  body.className = 'page-body'
  body.innerHTML = html
  document.body.appendChild(body)
  const root = document.createElement('div')
  document.body.appendChild(root)
  const opened: [string, HTMLElement][] = []
  const app = createApp({
    render: () => h(BlockMargin, {
      unreviewed,
      provenance: { 'b-1': PERSON_BYLINE, 'b-2': AGENT_BYLINE },
      onOpen: (id: string, trigger: HTMLElement) => opened.push([id, trigger]),
    }),
  })
  app.use(createTestI18n())
  app.mount(root)
  await nextTick()
  return { body, app, opened }
}

// Nuxt auto-imports these; the bare test app does not.
beforeEach(() => {
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('nextTick', nextTick)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('the unreviewed agent text marker', () => {
  it('rules the unreviewed blocks only', async () => {
    const { body } = await mount(['b-2'])

    expect(body.querySelector('#b-1')!.hasAttribute('data-agent-unreviewed')).toBe(false)
    expect(body.querySelector('#b-2')!.hasAttribute('data-agent-unreviewed')).toBe(true)
  })

  it('puts a robot at the start of an unreviewed block, naming the agent and its owner', async () => {
    const { body } = await mount(['b-2'])

    expect(body.querySelectorAll('[data-agent-mark]')).toHaveLength(1)
    const mark = body.querySelector<HTMLElement>('#b-2')!.firstElementChild as HTMLElement
    expect(mark.dataset.agentMark).toBe('b-2')
    expect(mark.title).toBe('Written by AI assistant for editor1, not reviewed')
    expect(mark.getAttribute('aria-label')).toBe(mark.title)
    expect(body.querySelector('[data-block-margin="b-2"] .okb-block-margin-tools')!.children).toHaveLength(1)
  })

  it('puts the robot of a list or table in its first item or cell', async () => {
    const { body } = await mount(['b-1', 'b-2', 'b-3', 'b-4', 'b-5'], [
      '<ul id="b-1"><li>One</li><li>Two</li></ul>',
      '<ol id="b-2"><li>One</li></ol>',
      '<table id="b-3"><thead><tr><th>A</th></tr></thead></table>',
      '<table id="b-4"><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>',
      '<dl id="b-5"><dt>Term</dt><dd>Text</dd></dl>',
    ].join(''))

    expect(body.querySelector('ul > li:first-child > [data-agent-mark="b-1"]')).not.toBeNull()
    expect(body.querySelector('ol > li > [data-agent-mark="b-2"]')).not.toBeNull()
    expect(body.querySelector('th > [data-agent-mark="b-3"]')).not.toBeNull()
    expect(body.querySelector('td > [data-agent-mark="b-4"]')).not.toBeNull()
    expect(body.querySelector('dt > [data-agent-mark="b-5"]')).not.toBeNull()
    expect(body.querySelectorAll(':is(ul, ol, table, dl) > [data-agent-mark]')).toHaveLength(0)
  })

  it('rules a rule or a plain image but gives it no robot', async () => {
    const { body } = await mount(['b-1', 'b-3'], '<hr id="b-1"><p id="b-2">Two.</p><p><img id="b-3" src="x.png" alt=""></p>')

    expect(body.querySelector('#b-1')!.hasAttribute('data-agent-unreviewed')).toBe(true)
    expect(body.querySelector('#b-3')!.hasAttribute('data-agent-unreviewed')).toBe(true)
    expect(body.querySelector('[data-agent-mark]')).toBeNull()
  })

  it('opens the block card from the robot', async () => {
    const { body, opened } = await mount(['b-2'])

    const mark = body.querySelector<HTMLElement>('[data-agent-mark="b-2"]')!
    mark.click()

    expect(opened).toEqual([['b-2', mark]])
  })

  it('marks nothing when no block is unreviewed', async () => {
    const { body } = await mount([])

    expect(body.querySelector('[data-agent-unreviewed]')).toBeNull()
    expect(body.querySelector('[data-agent-mark]')).toBeNull()
  })

  it('takes its marks away when it unmounts', async () => {
    const { body, app } = await mount(['b-2'])

    app.unmount()

    expect(body.querySelector('[data-agent-unreviewed]')).toBeNull()
    expect(body.querySelector('[data-agent-mark]')).toBeNull()
  })
})
