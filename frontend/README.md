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
- The UI language: the person's own choice, else the browser language, else
  the site's default language — among the site languages Drupal enables that
  the app ships, in Drupal's order (`/api/me`, `app/plugins/site-languages.ts`).
  The account menu offers the choice with two or more of them.
- `@nuxtjs/i18n` keeps the choice in its cookie (`okb_locale`) on
  `SESSION_COOKIE_DOMAIN`, so the server render is already in that language and
  Drupal answers in it too. Nuxt UI's own texts and `<html lang>` follow it.
- The language switches in the page with `setLocale()`, never by setting
  `locale`. Every text therefore reads `t()` while rendering: in the template,
  a `computed` or a getter (`useHead` titles), not once at setup.
- `npm run lint` fails on raw template text in `app/` (`eslint.config.mjs`).
- A component a vitest suite renders imports `useI18n` from `vue-i18n`; the
  suite installs `createTestI18n()` from `test/i18n.ts`.

## Adding a locale

1. Copy `i18n/locales/en/` to `i18n/locales/<code>/` and translate the values.
2. Add `{ code, language, name, files: localeMessageFiles('<code>') }` to
   `i18n.locales` in `nuxt.config.ts`.
3. The site offers it once Drupal has the language: `drush language:add <code>`.
