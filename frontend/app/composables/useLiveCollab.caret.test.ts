// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, toValue } from 'vue'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import { useBeforeUnloadGuard } from './useBeforeUnloadGuard'
import { useLiveCollab } from './useLiveCollab'
import { createTestI18n } from '~~/test/i18n'

/** How long the idle editor is watched. */
const IDLE_MS = 200

interface ProviderOptions {
  document: Y.Doc
  onAwarenessUpdate: (event: { states: unknown[] }) => void
}

// A provider with a real awareness, reporting its changes as Hocuspocus does.
vi.mock('@hocuspocus/provider', async () => {
  const { Awareness } = await import('y-protocols/awareness')
  return {
    HocuspocusProvider: class {
      awareness: Awareness
      destroy = vi.fn()
      onMessage = vi.fn()
      on = vi.fn()
      hasUnsyncedChanges = false
      constructor(options: ProviderOptions) {
        this.awareness = new Awareness(options.document)
        this.awareness.on('update', () => {
          options.onAwarenessUpdate({ states: [...this.awareness.getStates().values()] })
        })
      }
    },
  }
})
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    constructor() {
      throw new Error('IndexedDB unavailable')
    }
  },
  clearDocument: vi.fn(async () => {}),
}))

/** Stubs the auto-imports the composable uses. */
function stubAutoImports() {
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('shallowRef', shallowRef)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)
  vi.stubGlobal('toValue', toValue)
  vi.stubGlobal('useBeforeUnloadGuard', useBeforeUnloadGuard)
  vi.stubGlobal('onBeforeRouteLeave', () => {})
  vi.stubGlobal('onBeforeRouteUpdate', () => {})
  vi.stubGlobal('csrfToken', async () => 'browser-token')
}

/** Runs the composable inside a mounted component, as the editor does. */
function mountSession(ydoc: Y.Doc) {
  let session!: ReturnType<typeof useLiveCollab>
  const app = createApp(defineComponent({
    setup() {
      session = useLiveCollab({ ydoc, name: 'node:1', localKey: null, currentLocalKey: async () => null })
      return () => h('div')
    },
  }))
  app.use(createTestI18n())
  app.mount(document.createElement('div'))
  return { session, unmount: () => app.unmount() }
}

/** Mounts a focused editor whose caret is published through the session's provider. */
function mountFocusedEditor(ydoc: Y.Doc, provider: unknown): Editor {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: [
      Document,
      Paragraph,
      Text,
      Collaboration.configure({ document: ydoc }),
      CollaborationCaret.configure({ provider, user: { name: 'Me', color: '#123456' } }),
    ],
  })
  editor.commands.setContent('<p>idle</p>')
  editor.commands.focus('end')
  return editor
}

describe('a focused idle editor on the live session', () => {
  beforeEach(stubAutoImports)
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('dispatches no transactions', async () => {
    const ydoc = new Y.Doc()
    const { session, unmount } = mountSession(ydoc)
    await vi.waitFor(() => expect(session.provider.value).not.toBeNull())
    const editor = mountFocusedEditor(ydoc, session.provider.value)
    // Let the caret's first publish settle.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(editor.view.hasFocus()).toBe(true)

    let transactions = 0
    editor.on('transaction', () => { transactions++ })
    await new Promise(resolve => setTimeout(resolve, IDLE_MS))

    expect(transactions).toBe(0)
    editor.destroy()
    unmount()
  })
})
