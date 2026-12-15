// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { baseCompile } from '@intlify/message-compiler'
import { createTestI18n, EN_MESSAGE_FILES, LOCALE_MESSAGE_FILES } from './i18n'

/** Every message of a tree, by dotted key. */
function flatten(tree: Record<string, unknown>, prefix = ''): Record<string, string> {
  const flat: Record<string, string> = {}
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix + key
    if (value !== null && typeof value === 'object') {
      Object.assign(flat, flatten(value as Record<string, unknown>, `${path}.`))
    }
    else {
      flat[path] = String(value)
    }
  }
  return flat
}

/** What a translation must keep of a message: placeholders, links, plural forms. */
function syntaxOf(message: string) {
  return {
    placeholders: (message.match(/\{[^}]*\}/g) ?? []).sort(),
    links: (message.match(/@(?:\.\w+)?:[\w.]+/g) ?? []).sort(),
    pluralForms: message.split('|').length,
  }
}

/** A locale's files, by area name. */
function areasOf(code: string): Record<string, Record<string, unknown>> {
  const areas: Record<string, Record<string, unknown>> = {}
  for (const [path, messages] of Object.entries(LOCALE_MESSAGE_FILES)) {
    const [, locale, file] = path.match(/\/locales\/([^/]+)\/([^/]+)\.json$/)!
    if (locale === code) {
      areas[file!] = messages
    }
  }
  return areas
}

/** The locale codes with message files. */
const LOCALES = [...new Set(
  Object.keys(LOCALE_MESSAGE_FILES).map(path => path.split('/').at(-2)!),
)]

/** The locales translated from English. */
const TRANSLATIONS = LOCALES.filter(code => code !== 'en')

/** The compiler's errors for a message. */
function compileErrors(message: string): string[] {
  const errors: string[] = []
  baseCompile(message, { onError: error => errors.push(error.message) })
  return errors
}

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

  it.each(TRANSLATIONS)('in %s have the English areas, keys and message syntax', (code) => {
    const english = areasOf('en')
    const translated = areasOf(code)
    expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort())
    for (const [area, messages] of Object.entries(english)) {
      const source = flatten(messages)
      const target = flatten(translated[area]!)
      expect(Object.keys(target).sort(), area).toEqual(Object.keys(source).sort())
      for (const [key, message] of Object.entries(source)) {
        expect(syntaxOf(target[key]!), key).toEqual(syntaxOf(message))
      }
    }
  })

  it.each(LOCALES)('in %s all compile', (code) => {
    for (const messages of Object.values(areasOf(code))) {
      for (const [key, message] of Object.entries(flatten(messages))) {
        expect(compileErrors(message), key).toEqual([])
      }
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
