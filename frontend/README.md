# OpenKB frontend

The Nuxt app: reading, editing and the chat. The repository README covers the
stack, `docs/` the parts.

## UI text

- The UI shows no literal text: every string is a message key, `t('editor.save')`.
  Page content stays in the language it was written in.
- Messages live in `i18n/locales/<code>/<area>.json`. A file holds one area
  under its own name: `en/editor.json` is `{ "editor": { … } }`.
- English is the default and the fallback: a key missing in a locale shows its
  English text.
- The UI language is the account's preferred language in Drupal (`langcode` on
  `/api/me`), when the app has messages for it; English otherwise. Nuxt UI's
  own texts and `<html lang>` follow it.
- The locale is fixed for the life of a page, so a text read once at setup is
  always right. A language that differs from the rendered one reloads the page
  once (`app/plugins/ui-language.ts`).
- `npm run lint` fails on raw template text in `app/` (`eslint.config.mjs`).
- A component a vitest suite renders imports `useI18n` from `vue-i18n`; the
  suite installs `createTestI18n()` from `test/i18n.ts`.

## Adding a locale

1. Copy `i18n/locales/en/` to `i18n/locales/<code>/` and translate the values.
2. Add `{ code, language, name, files: localeMessageFiles('<code>') }` to
   `i18n.locales` in `nuxt.config.ts`.
3. Add Nuxt UI's locale of that language (`@nuxt/ui/locale`) to
   `NUXT_UI_LOCALES` in `app/app.vue`.
4. In Drupal, add the language, so accounts can prefer it.
