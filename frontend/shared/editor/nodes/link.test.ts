// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { buildCommitSchemaExtensions } from '#shared/editor/schema'
import { parseMarkdownToJson, serializeDocToMarkdown } from '#shared/comark/markdown-engine'

let editor: Editor

/** Opens an editor on `markdown` with the caret at the end of its last paragraph. */
async function openEditorAtEnd(markdown: string): Promise<void> {
  editor = new Editor({
    extensions: buildCommitSchemaExtensions(),
    content: await parseMarkdownToJson(markdown),
  })
  editor.commands.setTextSelection(editor.state.doc.content.size - 1)
}

/** Presses ArrowRight in the editor. */
function pressArrowRight(): void {
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
}

/** Types like the view does: the text takes the stored marks, else the caret's. */
function typeAtCaret(text: string): void {
  const { from, to } = editor.state.selection
  editor.view.dispatch(editor.state.tr.insertText(text, from, to))
}

/** The document as comark markdown. */
async function serializedMarkdown(): Promise<string> {
  return (await serializeDocToMarkdown(editor.getJSON())).trim()
}

/** The mark names on the text node that holds `text`. */
function markNamesOnTextHolding(text: string): string[] {
  let names: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text!.includes(text)) names = node.marks.map(mark => mark.type.name).sort()
  })
  return names
}

/** The href of the link on the text node that holds `text`, or null when it has none. */
function linkOnTextHolding(text: string): string | null {
  let href: string | null = null
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text!.includes(text)) href = node.marks.find(mark => mark.type.name === 'link')?.attrs.href ?? null
  })
  return href
}

afterEach(() => editor?.destroy())

describe('ArrowRight at the end of a paragraph', () => {
  it('leaves both marks of a linked inline code', async () => {
    await openEditorAtEnd('See [`code`](https://example.com)')
    pressArrowRight()
    typeAtCaret('more text')
    expect(await serializedMarkdown()).toBe('See [`code`](https://example.com) more text')
  })

  it('leaves a plain inline code', async () => {
    await openEditorAtEnd('See `code`')
    pressArrowRight()
    typeAtCaret('more text')
    expect(await serializedMarkdown()).toBe('See `code` more text')
  })

  it('leaves a plain link', async () => {
    await openEditorAtEnd('See [the guide](https://example.com)')
    pressArrowRight()
    typeAtCaret('more text')
    expect(await serializedMarkdown()).toBe('See [the guide](https://example.com) more text')
  })

  it('keeps a mark that does not exit', async () => {
    await openEditorAtEnd('See **[`code`](https://example.com)**')
    pressArrowRight()
    typeAtCaret('more')
    expect(markNamesOnTextHolding('more')).toEqual(['bold'])
  })
})

describe('typing at the end without ArrowRight', () => {
  it('continues a plain inline code', async () => {
    await openEditorAtEnd('See `code`')
    typeAtCaret('more')
    expect(await serializedMarkdown()).toBe('See `codemore`')
  })
})

describe('typing after a link inside bold', () => {
  it('keeps the space before the typed text', async () => {
    await openEditorAtEnd('See [**the guide**](https://example.com)')
    for (const character of ' more') typeAtCaret(character)
    expect(await serializedMarkdown()).toBe('See [**the guide**](https://example.com) **more**')
  })
})

describe('autolink', () => {
  /** Types ` text ` after "See", one character at a time: the space after it is what autolinks. */
  async function typeAfterSee(text: string): Promise<void> {
    await openEditorAtEnd('See')
    for (const character of ` ${text} `) typeAtCaret(character)
  }

  it.each([
    ['https://example.com/a', 'https://example.com/a'],
    ['http://example.dev', 'http://example.dev'],
    ['www.example.dev', 'http://www.example.dev'],
    ['a@example.com', 'mailto:a@example.com'],
  ])('links typed %s to %s', async (text, href) => {
    await typeAfterSee(text)
    expect(linkOnTextHolding(text)).toBe(href)
  })

  it.each(['example.ai', 'example.com', 'README.md', 'docs.example.dev', 'foo.www.example.dev'])('keeps typed %s as text', async (text) => {
    await typeAfterSee(text)
    expect(linkOnTextHolding(text)).toBeNull()
  })

  it.each(['example.ai', 'README.md', 'docs.example.dev'])('keeps pasted %s as text', async (text) => {
    await openEditorAtEnd('See')
    typeAtCaret(' ')
    editor.view.pasteText(text)
    expect(linkOnTextHolding(text)).toBeNull()
  })

  it('links a pasted https URL', async () => {
    await openEditorAtEnd('See')
    typeAtCaret(' ')
    editor.view.pasteText('https://example.com/a')
    expect(linkOnTextHolding('https://example.com/a')).toBe('https://example.com/a')
  })
})
