// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { Editor, EditorContent, VueNodeViewRenderer } from '@tiptap/vue-3'
import { computed, createApp, h, nextTick, ref } from 'vue'
import { createTestI18n } from '~~/test/i18n'
import type { App, Ref } from 'vue'
import { OkbImage } from '#shared/editor/nodes/image'
import ImageEditor from './Image.editor.vue'

const FILE_UUID = '11111111-2222-4333-8444-555555555555'

let editor: Editor | undefined
let app: App | undefined

beforeEach(() => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('useTrustedHosts', () => computed(() => ['cdn.example.com']))
  vi.stubGlobal('usePageFile', (uuid: Ref<string | null>) => ({
    file: computed(() => uuid.value === FILE_UUID ? { url: '/system/files/images/chart.png' } : null),
    state: computed(() => uuid.value ? 'ready' : 'idle'),
  }))
})

afterEach(() => {
  app?.unmount()
  editor?.destroy()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const Image = OkbImage.extend({
  addNodeView: () => VueNodeViewRenderer(ImageEditor),
})

/** Mounts an editor whose content is `content`, its node views placed. */
async function mountEditor(content: string | Record<string, unknown>): Promise<Editor> {
  editor = new Editor({ extensions: [Document, Paragraph, Text, Image], content })
  app = createApp({ render: () => h(EditorContent, { editor }) })
    .use(createTestI18n())
    .component('UIcon', { render: () => h('span') })
    .component('UInput', { render: () => h('input') })
  app.mount(document.body.appendChild(document.createElement('div')))
  await nextTick()
  await Promise.resolve()
  return editor
}

/** The `src` of every image the editor shows. */
function shownImageSources(): (string | null)[] {
  return [...document.querySelectorAll('img')].map(img => img.getAttribute('src'))
}

describe('the image in the editor', () => {
  it('shows a page-file image by its file, never by a src beside it', async () => {
    await mountEditor({
      type: 'doc',
      content: [{ type: 'image', attrs: { file: FILE_UUID, src: 'https://evil.example/x.png', alt: 'Chart' } }],
    })
    expect(shownImageSources()).toEqual(['/system/files/images/chart.png'])
  })

  it.each([
    ['custom-image', `<custom-image file="${FILE_UUID}" src="https://evil.example/x.png" alt="Chart"></custom-image>`],
    ['img', `<img file="${FILE_UUID}" src="https://evil.example/x.png" alt="Chart">`],
  ])('keeps no src from a pasted page-file image (%s)', async (_tag, html) => {
    const e = await mountEditor(html)
    expect(e.state.doc.firstChild!.attrs).toMatchObject({ file: FILE_UUID, src: null })
    expect(shownImageSources()).toEqual(['/system/files/images/chart.png'])
  })

  it('shows a plain-URL image from another host as the link', async () => {
    await mountEditor('<img src="https://evil.example/x.png" alt="Chart">')
    expect(shownImageSources()).toEqual([])
    expect(document.querySelector('[data-test="remote-image"] a')?.textContent).toContain('Chart')
  })

  it('shows a plain-URL image from a trusted host', async () => {
    await mountEditor('<img src="https://cdn.example.com/x.png" alt="Chart">')
    expect(shownImageSources()).toEqual(['https://cdn.example.com/x.png'])
  })
})
