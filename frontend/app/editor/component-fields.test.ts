// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import type { AnyExtension, Node } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { buildCommitSchemaExtensions } from '../../server/utils/editor-schema'
import { comarkComponentDeclarations, todayIsoDate } from '#shared/utils/comark-components'
import { ComponentFields, EMPTY_LINE_CLASS, FIELD_ATTRIBUTE, insertComponentAtCaret, insertedComponentNode } from './component-fields'

let editor: Editor | null = null

afterEach(() => {
  editor?.destroy()
  editor = null
})

/** An editor with the commit schema and the component fields' keys, rules and hints; `replacing` swaps nodes of the same name. */
function editorWith(content: Record<string, unknown>, replacing: AnyExtension[] = []): Editor {
  const names = new Set(replacing.map(extension => extension.name))
  const schema = buildCommitSchemaExtensions().filter(extension => !names.has(extension.name))
  editor = new Editor({ element: document.createElement('div'), extensions: [...schema, ...replacing, ComponentFields], content })
  document.body.append(editor.view.dom)
  return editor
}

/** The decision with a node view that draws its title field, as `ComponentNodeView.vue` does. */
const DecisionWithTitleField = (buildCommitSchemaExtensions().find(extension => extension.name === 'decision') as Node).extend({
  /** A box with a title input and the body. */
  addNodeView() {
    return () => {
      const dom = document.createElement('div')
      const title = document.createElement('input')
      title.setAttribute(FIELD_ATTRIBUTE, 'title')
      const contentDOM = document.createElement('div')
      dom.append(title, contentDOM)
      return { dom, contentDOM }
    }
  },
})

/** Types `text` at the caret one character at a time, through the input rules. */
function typeText(target: Editor, text: string) {
  for (const char of text) {
    const { from, to } = target.state.selection
    const handled = target.view.someProp('handleTextInput', f => f(target.view, from, to, char, () => target.state.tr.insertText(char, from, to)))
    if (!handled) {
      target.view.dispatch(target.state.tr.insertText(char, from, to))
    }
  }
}

/** Presses a key through the editor's keymaps. */
function pressKey(target: Editor, key: string) {
  const event = new KeyboardEvent('keydown', { key })
  target.view.someProp('handleKeyDown', f => f(target.view, event))
}

/** A paragraph JSON node with `text`, or an empty one. */
const paragraph = (text = '') => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) })

describe('a decision insert', () => {
  it('is accepted, dated today, owned by who inserts it and has an empty body', () => {
    expect(insertedComponentNode(comarkComponentDeclarations.decision!, { user: { uid: 7, name: 'Avery Quinn' } })).toEqual({
      type: 'decision',
      attrs: { title: null, status: 'accepted', date: todayIsoDate(), owner: 'Avery Quinn (7)' },
      content: [{ type: 'paragraph' }],
    })
  })

  it('has no owner while the account is not known', () => {
    expect(insertedComponentNode(comarkComponentDeclarations.decision!, { user: null }).attrs.owner).toBeNull()
  })

  it('goes in at the caret from the menu, the caret in its body', () => {
    const target = editorWith({ type: 'doc', content: [paragraph('Before'), paragraph()] })
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    insertComponentAtCaret(target, comarkComponentDeclarations.decision!)
    expect(target.state.doc.child(1).type.name).toBe('decision')
    expect(target.state.selection.$from.node(-1).type.name).toBe('decision')
  })

  it('from the menu replaces the empty line it is on, and keeps a line with text', () => {
    const target = editorWith({ type: 'doc', content: [paragraph('Before'), paragraph()] })
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    insertComponentAtCaret(target, comarkComponentDeclarations.decision!)
    expect(target.state.doc.toString()).toBe('doc(paragraph("Before"), decision(paragraph), paragraph)')

    target.commands.setTextSelection(7)
    insertComponentAtCaret(target, comarkComponentDeclarations.decision!)
    expect(target.state.doc.child(0).toString()).toBe('paragraph("Before")')
    expect(target.state.doc.child(1).type.name).toBe('decision')
  })

  it('comes from `<>` and a space at the start of an empty line, and not mid-line', () => {
    const target = editorWith({ type: 'doc', content: [paragraph('Before'), paragraph()] })
    target.commands.setTextSelection(target.state.doc.content.size - 1)
    typeText(target, '<> ')
    const decision = target.getJSON().content![1]!
    expect(decision).toMatchObject({ type: 'decision', attrs: { status: 'accepted', date: todayIsoDate() } })
    expect(target.state.selection.$from.node(-1).type.name).toBe('decision')

    target.commands.setTextSelection(4)
    typeText(target, '<> ')
    expect(target.getJSON().content![0]).toMatchObject({ type: 'paragraph', content: [{ text: 'Bef<> ore' }] })
  })

  it('does not come from `<>` and a space with text after the caret, and keeps that text', () => {
    const target = editorWith({ type: 'doc', content: [paragraph('<>keep this text')] })
    target.commands.setTextSelection(3)
    typeText(target, ' ')
    expect(target.state.doc.toString()).toBe('doc(paragraph("<> keep this text"))')
  })

  it('comes from `<>` and a space in an empty list item, as from the menu, the title holding the focus', async () => {
    /** A bullet list with one item of `text`. */
    const listWith = (text: string) => ({ type: 'bulletList', content: [{ type: 'listItem', content: [paragraph(text)] }] })
    const fromShortcut = editorWith({ type: 'doc', content: [listWith('')] }, [DecisionWithTitleField])
    fromShortcut.commands.setTextSelection(3)
    typeText(fromShortcut, '<> ')
    const shortcutDoc = fromShortcut.state.doc.toString()
    await vi.waitFor(() => expect(document.activeElement?.getAttribute(FIELD_ATTRIBUTE)).toBe('title'))
    fromShortcut.destroy()
    const fromMenu = editorWith({ type: 'doc', content: [listWith('')] }, [DecisionWithTitleField])
    fromMenu.commands.setTextSelection(3)
    insertComponentAtCaret(fromMenu, comarkComponentDeclarations.decision!)
    expect(shortcutDoc).toBe(fromMenu.state.doc.toString())
    expect(shortcutDoc).toContain('decision(paragraph)')
    await vi.waitFor(() => expect(document.activeElement?.getAttribute(FIELD_ATTRIBUTE)).toBe('title'))
  })

  it('does not go into a table cell, from `<>` and a space or from the menu', () => {
    const cell = { type: 'tableCell', content: [paragraph()] }
    const target = editorWith({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell, cell] }] }] })
    target.commands.setTextSelection(4)
    expect(target.state.selection.$from.node(-1).type.name).toBe('tableCell')
    const before = target.state.doc.toString()
    expect(insertComponentAtCaret(target, comarkComponentDeclarations.decision!)).toBe(false)
    expect(target.state.doc.toString()).toBe(before)
    typeText(target, '<> ')
    expect(target.state.doc.toString()).not.toContain('decision')
    expect(target.state.selection.$from.parent.textContent).toBe('<> ')
  })

  it('does not go into a table header cell either', () => {
    const header = { type: 'tableHeader', content: [paragraph()] }
    const target = editorWith({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [header, header] }] }] })
    target.commands.setTextSelection(4)
    expect(target.state.selection.$from.node(-1).type.name).toBe('tableHeader')
    const before = target.state.doc.toString()
    expect(insertComponentAtCaret(target, comarkComponentDeclarations.decision!)).toBe(false)
    expect(target.state.doc.toString()).toBe(before)
    typeText(target, '<> ')
    expect(target.state.doc.toString()).not.toContain('decision')
  })

  it('marks its empty body line for the hint, and not once there is text', () => {
    const target = editorWith({ type: 'doc', content: [{ type: 'decision', attrs: { status: 'accepted' }, content: [paragraph()] }] })
    expect(target.view.dom.querySelectorAll(`custom-decision .${EMPTY_LINE_CLASS}`)).toHaveLength(1)
    target.commands.setTextSelection(2)
    target.commands.insertContent('Ship it.')
    expect(target.view.dom.querySelector(`custom-decision .${EMPTY_LINE_CLASS}`)).toBeNull()
  })
})

describe('Enter in a component body', () => {
  /** A decision with the given body lines and a paragraph after it; the caret at the end of its last line. */
  function decisionWithLines(lines: string[]): Editor {
    const target = editorWith({ type: 'doc', content: [{ type: 'decision', content: lines.map(line => paragraph(line)) }, paragraph('After')] })
    const decision = target.state.doc.firstChild!
    target.view.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, decision.nodeSize - 2)))
    return target
  }

  it('on an empty last line leaves the component, the caret on a new line below it', () => {
    const target = decisionWithLines(['Ship it.', ''])
    pressKey(target, 'Enter')
    expect(target.state.doc.toString()).toBe('doc(decision(paragraph("Ship it.")), paragraph, paragraph("After"))')
    expect(target.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(target.state.selection.$from.depth).toBe(1)
  })

  it('on a line with text stays in the body; on the only, empty line keeps it and leaves', () => {
    const withText = decisionWithLines(['Ship it.'])
    pressKey(withText, 'Enter')
    expect(withText.state.doc.toString()).toBe('doc(decision(paragraph("Ship it."), paragraph), paragraph("After"))')
    withText.destroy()
    const onlyLine = decisionWithLines([''])
    pressKey(onlyLine, 'Enter')
    expect(onlyLine.state.doc.toString()).toBe('doc(decision(paragraph), paragraph, paragraph("After"))')
  })
})

describe('Backspace in a component body', () => {
  /** A paragraph, then a `type` component with the given body lines; the caret `offset` positions into its body. */
  function componentWithCaret(lines: string[], offset: number, type = 'decision', attrs: Record<string, unknown> = { title: 'Ship' }): Editor {
    const target = editorWith({ type: 'doc', content: [paragraph('Before'), { type, attrs, content: lines.map(line => paragraph(line)) }] })
    const bodyStart = target.state.doc.firstChild!.nodeSize + 2
    target.view.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, bodyStart + offset)))
    return target
  }

  /** Presses `combo` (`Shift-Backspace`, `Ctrl-h`, …), as TipTap's key map sees it off macOS. */
  function pressCombo(target: Editor, combo: string) {
    const event = new KeyboardEvent('keydown', {
      key: combo.split('-').pop(),
      shiftKey: combo.includes('Shift-'),
      altKey: combo.includes('Alt-'),
      ctrlKey: combo.includes('Mod-') || combo.includes('Ctrl-'),
      metaKey: false,
    })
    target.view.someProp('handleKeyDown', f => f(target.view, event))
  }

  it.each([
    ['the first line', ['Because.']],
    ['an empty only line', ['']],
  ])('at the start of %s keeps the decision and its fields', (_, lines) => {
    const target = componentWithCaret(lines, 0)
    const before = target.state.doc.toString()
    pressKey(target, 'Backspace')
    expect(target.state.doc.toString()).toBe(before)
    expect(target.state.doc.child(1).attrs.title).toBe('Ship')
  })

  it.each(['Mod-Backspace', 'Shift-Backspace'])('%s at the body start keeps the decision too', (combo) => {
    const target = componentWithCaret(['Because.'], 0)
    const before = target.state.doc.toString()
    pressCombo(target, combo)
    expect(target.state.doc.toString()).toBe(before)
  })

  it.each(['Alt-Backspace', 'Ctrl-h'])('%s, a Backspace on macOS, at the body start keeps the decision too', (combo) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const target = componentWithCaret(['Because.'], 0)
    vi.restoreAllMocks()
    const before = target.state.doc.toString()
    pressCombo(target, combo)
    expect(target.state.doc.toString()).toBe(before)
  })

  it('keeps an infobox, whose title is in place too', () => {
    const target = componentWithCaret(['Note.'], 0, 'infobox', { title: 'Good to know' })
    const before = target.state.doc.toString()
    pressKey(target, 'Backspace')
    expect(target.state.doc.toString()).toBe(before)
  })

  it('unwraps a callout, which has no fields', () => {
    const target = componentWithCaret(['Note.'], 0, 'callout', {})
    pressKey(target, 'Backspace')
    expect(target.state.doc.toString()).toBe('doc(paragraph("Before"), paragraph("Note."), paragraph)')
  })

  it('joins a later line into the one above, as in any body', () => {
    const secondLineStart = 'Because.'.length + 2
    const target = componentWithCaret(['Because.', 'More.'], secondLineStart)
    pressKey(target, 'Backspace')
    expect(target.state.doc.child(1).toString()).toBe('decision(paragraph("Because.More."))')
  })
})

describe('Shift+Tab in a component body', () => {
  /** The decision with an input per in-place field, as `ComponentNodeView.vue` draws them. */
  const DecisionWithFields = (buildCommitSchemaExtensions().find(extension => extension.name === 'decision') as Node).extend({
    /** A box with the field inputs and the body. */
    addNodeView() {
      return () => {
        const dom = document.createElement('div')
        for (const name of comarkComponentDeclarations.decision!.propsEditedInPlace) {
          const field = document.createElement('input')
          field.setAttribute(FIELD_ATTRIBUTE, name)
          dom.append(field)
        }
        const contentDOM = document.createElement('div')
        dom.append(contentDOM)
        return { dom, contentDOM }
      }
    },
  })

  it('puts the focus into the last field, the owner', () => {
    const target = editorWith({ type: 'doc', content: [{ type: 'decision', content: [paragraph('Because.')] }] }, [DecisionWithFields])
    target.view.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, 3)))
    target.view.someProp('handleKeyDown', f => f(target.view, new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true })))
    expect(document.activeElement?.getAttribute(FIELD_ATTRIBUTE)).toBe('owner')
  })
})
