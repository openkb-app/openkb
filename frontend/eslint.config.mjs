// @ts-check
import vueI18n from '@intlify/eslint-plugin-vue-i18n'
import { createConfigForNuxt } from '@nuxt/eslint-config/flat'

/**
 * The lint guard: UI text comes from message keys (`i18n/locales/`).
 *
 * - `no-raw-text`: template text in `app/` is a message key. Text of
 *   punctuation, digits and symbols only is not a message.
 * - `no-missing-keys`: every key the code names resolves.
 * - Nuxt's config supplies the parsers for `.vue` and `.ts`; its rules are off.
 */
export default createConfigForNuxt(
  { features: { import: false } },
  {
    name: 'okb/linter-options',
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    name: 'okb/message-keys',
    files: ['app/**/*.vue', 'app/**/*.ts'],
    ignores: ['**/*.test.ts'],
    plugins: { '@intlify/vue-i18n': vueI18n },
    settings: {
      'vue-i18n': {
        localeDir: {
          pattern: './i18n/locales/*/*.json',
          localePattern: /^.*\/(?<locale>[\w-]+)\/[^/]+\.json$/,
          localeKey: 'path',
        },
        messageSyntaxVersion: '^11.0.0',
      },
    },
    rules: {
      '@intlify/vue-i18n/no-missing-keys': 'error',
    },
  },
  {
    name: 'okb/keyed-template-text',
    files: ['app/**/*.vue'],
    rules: {
      '@intlify/vue-i18n/no-raw-text': ['error', {
        attributes: { '/.+/': ['aria-label', 'title', 'placeholder', 'alt', 'label', 'description'] },
        ignorePattern: '^[\\s\\d\\p{P}\\p{S}]+$',
      }],
    },
  },
).onResolved(configs => configs.map(config => (config.name?.startsWith('nuxt/') ? { ...config, rules: {} } : config)))
