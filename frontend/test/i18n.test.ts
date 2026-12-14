// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { createTestI18n, EN_MESSAGE_FILES } from './i18n'

/** A component that renders keys of a fixture area. */
const Greeting = defineComponent({
  setup() {
    const { t } = useI18n()
    return () => h('p', [t('demo.greeting', { name: 'Ada' }), ' / ', t('demo.pages', 3), ' / ', t('demo.untranslated')])
  },
})

describe('the UI messages', () => {
  it('ship one area per English file, under the file name', () => {
    for (const [path, messages] of Object.entries(EN_MESSAGE_FILES)) {
      const area = path.split('/').pop()!.replace(/\.json$/, '')
      expect(Object.keys(messages), path).toEqual([area])
    }
  })

  it('switch a rendered component to a fixture locale, English filling its gaps', async () => {
    const i18n = createTestI18n({
      en: {
        demo: {
          greeting: 'Hello {name}',
          pages: 'no pages | one page | {count} pages',
          untranslated: 'Only in English',
        },
      },
      xx: {
        demo: {
          greeting: 'Xello {name}',
          pages: 'xo pages | xone page | {count} xpages',
        },
      },
    })
    const root = document.createElement('div')
    createApp(Greeting).use(i18n).mount(root)
    expect(root.textContent).toBe('Hello Ada / 3 pages / Only in English')

    i18n.global.locale.value = 'xx'
    await nextTick()
    expect(root.textContent).toBe('Xello Ada / 3 xpages / Only in English')
  })
})
