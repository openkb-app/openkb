/**
 * What the help page at `/help/shortcuts` lists: the keys the app and the
 * editor answer to, the sequences that open a picker, and the markdown the
 * editor converts as it is typed.
 *
 * The rows live in the repo next to the code they describe, so a release
 * cannot ship a page naming a shortcut nothing binds. `appShortcuts` carries
 * the `defineShortcuts` id of every entry and `help-shortcuts.test.ts` holds
 * them to the keys of `appShortcutBindings`.
 *
 * Every `what` is plain prose — the page renders it as text. A spelling that
 * has to read as code belongs in `keys` or `code`.
 */
import type { ComposerTranslation } from 'vue-i18n'

/** One row of a key table: the keys as `UKbd` values, and what they do. */
export interface ShortcutRow {
  keys: string[]
  what: string
}

/** An app shortcut, named by the `defineShortcuts` id the layout binds. */
export interface AppShortcutRow {
  /** The `defineShortcuts` key, e.g. `meta_k`. */
  id: string
  what: string
}

/** One row of a markdown table: what is typed or stored, and what it means. */
export interface TypedRow {
  code: string
  what: string
}

/**
 * A `defineShortcuts` id as `UKbd` values — `meta_k` → `['meta', 'K']`.
 * `meta` renders ⌘ on macOS and Ctrl elsewhere; a single letter is a key cap.
 */
export function shortcutKeys(id: string): string[] {
  return id.split('_').map(part => (part.length === 1 ? part.toUpperCase() : part))
}

/** The app's own shortcuts — `composables/useAppShortcuts.ts`. */
export function appShortcuts(t: ComposerTranslation): AppShortcutRow[] {
  return [
    { id: 'meta_k', what: t('shortcuts.app.search') },
    { id: 'meta_j', what: t('shortcuts.app.chat') },
  ]
}

/** What the editor binds: TipTap's own keymaps, plus the Y.js undo history. */
export function editorShortcuts(t: ComposerTranslation): ShortcutRow[] {
  return [
    { keys: ['meta', 'Z'], what: t('shortcuts.editor.undo') },
    { keys: ['meta', 'shift', 'Z'], what: t('toolbar.redo') },
    { keys: ['meta', 'Y'], what: t('toolbar.redo') },
    { keys: ['meta', 'B'], what: t('format.bold') },
    { keys: ['meta', 'I'], what: t('format.italic') },
    { keys: ['meta', 'U'], what: t('shortcuts.editor.underline') },
    { keys: ['meta', 'shift', 'S'], what: t('format.strikethrough') },
    { keys: ['meta', 'E'], what: t('format.inlineCode') },
    { keys: ['meta', 'alt', '2'], what: t('shortcuts.editor.heading') },
    { keys: ['meta', 'alt', '0'], what: t('shortcuts.editor.paragraph') },
    { keys: ['meta', 'shift', '8'], what: t('format.bulletList') },
    { keys: ['meta', 'shift', '7'], what: t('format.orderedList') },
    { keys: ['meta', 'shift', '9'], what: t('format.taskList') },
    { keys: ['tab'], what: t('shortcuts.editor.listIndent') },
    { keys: ['shift', 'tab'], what: t('shortcuts.editor.listOutdent') },
    { keys: ['meta', 'shift', 'B'], what: t('format.quote') },
    { keys: ['meta', 'alt', 'C'], what: t('format.codeBlock') },
    { keys: ['shift', 'enter'], what: t('shortcuts.editor.lineBreak') },
    { keys: ['meta', 'enter'], what: t('shortcuts.editor.lineBreak') },
    { keys: ['meta', 'X'], what: t('shortcuts.editor.cutBlock') },
    { keys: ['meta', 'C'], what: t('shortcuts.editor.copyBlock') },
    { keys: ['meta', 'V'], what: t('shortcuts.editor.paste') },
    { keys: ['meta', 'K'], what: t('shortcuts.editor.linkBubble') },
    { keys: ['meta', 'Click'], what: t('shortcuts.editor.openLink') },
    { keys: ['tab'], what: t('shortcuts.editor.tabForward') },
    { keys: ['shift', 'tab'], what: t('shortcuts.editor.tabBack') },
    { keys: ['enter'], what: t('shortcuts.editor.enterField') },
    { keys: ['arrowup'], what: t('shortcuts.editor.arrowUpTitle') },
    { keys: ['backspace'], what: t('shortcuts.editor.backspaceFields') },
    { keys: ['escape'], what: t('shortcuts.editor.escape') },
  ]
}

/** The sequences that open something while typing in the editor. */
export function typedTriggers(t: ComposerTranslation): TypedRow[] {
  return [
    { code: '/', what: t('shortcuts.triggers.blockMenu') },
    { code: '[[', what: t('shortcuts.triggers.pageLink') },
    { code: '[^', what: t('shortcuts.triggers.citation') },
    { code: '@', what: t('shortcuts.triggers.mention') },
    { code: ':', what: t('shortcuts.triggers.emoji') },
  ]
}

/** Markdown the editor turns into a block or a mark while it is typed. */
export function markdownRules(t: ComposerTranslation): TypedRow[] {
  return [
    { code: '# ', what: t('shortcuts.markdown.heading') },
    { code: '- ', what: t('shortcuts.markdown.bulletList') },
    { code: '1. ', what: t('shortcuts.markdown.orderedList') },
    { code: '[ ] ', what: t('shortcuts.markdown.taskList') },
    { code: '> ', what: t('format.quote') },
    { code: '```js ', what: t('shortcuts.markdown.codeBlock') },
    { code: '---', what: t('format.horizontalRule') },
    { code: '<> ', what: t('shortcuts.markdown.decision') },
    { code: '**bold**', what: t('shortcuts.markdown.bold') },
    { code: '*italic*', what: t('shortcuts.markdown.italic') },
    { code: '~~strike~~', what: t('format.strikethrough') },
    { code: '`code`', what: t('format.inlineCode') },
  ]
}
