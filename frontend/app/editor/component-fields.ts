import { Extension, InputRule, isiOS, isMacOS } from '@tiptap/core'
import type { ChainedCommands, Editor } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Placeholder } from '@tiptap/extensions'
import { Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { comarkEditorParts } from '#okb-comark-editor-parts'
import { comarkComponentDeclarations, defaultAttributeOfProp, insertedComponentMeta, listBlockComponentDeclarations, todayIsoDate } from '#shared/utils/comark-components'
import type { ComarkComponentDeclaration, ComarkInsertContext, ComarkPropDeclaration } from '#shared/utils/comark-components'
import { formatUserRefs } from '#shared/utils/comark-prop-types'

/**
 * The block components' props edited in place (ADR 0022, ADR 0025): the
 * fields the node view renders, the keys between them and the body, the
 * insert with its declared values, and the body's hint.
 */

/** The class TipTap's `Placeholder` puts on every empty line; CSS shows a component's body hint on it. */
export const EMPTY_LINE_CLASS = 'okb-empty-line'

/** The attribute that marks a prop's field in `ComponentNodeView.vue`; its value is the prop name. */
export const FIELD_ATTRIBUTE = 'data-okb-field'

/** Whether a block component has a slash-menu entry: its editor part's `menu: false` leaves it out. */
export function hasMenuEntry(declaration: ComarkComponentDeclaration): boolean {
  return comarkEditorParts[declaration.tag]?.menu !== false
}

/** Who inserts a component: the account the collaboration caret shows, once its uid is known. */
export function insertContextOfEditor(editor: Editor): ComarkInsertContext {
  const caret = editor.extensionManager.extensions.find(extension => extension.name === 'collaborationCaret')
  const user = caret?.options.user as { uid?: number, name?: string } | undefined
  return { user: user?.uid && user.name ? { uid: user.uid, name: user.name } : null }
}

/** A prop's value at insert time: computed by its `insertValue`, else its `example`, else its default. */
function insertedPropValue(prop: ComarkPropDeclaration, context: ComarkInsertContext): unknown {
  if (prop.insertValue === 'today') {
    return todayIsoDate()
  }
  if (prop.insertValue === 'current-user') {
    return context.user ? formatUserRefs([context.user]) : null
  }
  return prop.example ?? defaultAttributeOfProp(prop)
}

/** The node a block component is inserted as: its props' insert values, and its `placeholder` as the body's text. */
export function insertedComponentNode(declaration: ComarkComponentDeclaration, context: ComarkInsertContext) {
  const attrs = Object.fromEntries(Object.entries(declaration.props).map(([name, prop]) => [name, insertedPropValue(prop, context)]))
  const body = declaration.placeholder ? [{ type: 'text', text: declaration.placeholder }] : undefined
  return {
    type: declaration.tag,
    attrs,
    ...(declaration.slot ? { content: [{ type: 'paragraph', ...(body ? { content: body } : {}) }] } : {}),
  }
}

/** The position of the first `tag` node at or after `from`. */
function findComponentPosFrom(doc: PmNode, tag: string, from: number): number | null {
  let found: number | null = null
  doc.nodesBetween(Math.max(0, from), doc.content.size, (node, pos) => {
    if (found !== null) {
      return false
    }
    if (node.type.name === tag && pos >= from) {
      found = pos
    }
    return found === null
  })
  return found
}

/** The component's field of `name`, once its node view has drawn it. */
function fieldOfComponent(view: EditorView, pos: number, name: string): HTMLElement | null {
  if (view.isDestroyed) {
    return null
  }
  const dom = view.nodeDOM(pos)
  if (!(dom instanceof HTMLElement)) {
    return null
  }
  return dom.querySelector<HTMLElement>(`[${FIELD_ATTRIBUTE}="${name}"]`)
}

/** The element that takes the focus of a field: the field itself, or the first focusable part of a composite one. */
function focusTargetOfField(field: HTMLElement): HTMLElement {
  if (field.matches('input, select, textarea, button')) {
    return field
  }
  return field.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea')
    ?? field.querySelector<HTMLElement>('[contenteditable="true"], button')
    ?? field
}

/** Focuses a component's field; the node view mounts a few frames after the insert, so it waits for it. */
export function focusComponentField(view: EditorView, pos: number, name: string, framesLeft = 10): void {
  const field = fieldOfComponent(view, pos, name)
  if (field) {
    focusTargetOfField(field).focus()
    return
  }
  if (framesLeft > 0) {
    requestAnimationFrame(() => focusComponentField(view, pos, name, framesLeft - 1))
  }
}

/** Sets the caret at the start of a component's body, or after a component without one. */
export function moveCaretIntoComponentBody(editor: Editor, pos: number): void {
  const node = editor.state.doc.nodeAt(pos)
  if (!node) {
    return
  }
  const target = node.isAtom
    ? Selection.near(editor.state.doc.resolve(pos + node.nodeSize))
    : Selection.findFrom(editor.state.doc.resolve(pos + 1), 1, true)
  if (!target) {
    return
  }
  editor.view.dispatch(editor.state.tr.setSelection(target).scrollIntoView())
  editor.view.focus()
}

/** The nodes a block component cannot sit in: markdown tables keep one line of inline text per cell. */
const TABLE_CELL_TYPES = new Set(['tableCell', 'tableHeader'])

/** Whether the caret sits inside a table cell. */
export function inTableCell(state: EditorState): boolean {
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    if (TABLE_CELL_TYPES.has($from.node(depth).type.name)) {
      return true
    }
  }
  return false
}

/**
 * Inserts a block component at the caret with `chain` and puts the focus into
 * its first field, or its body without one. Refused inside a table cell.
 *
 * - `state`: the state `chain` works on, read again after the insert.
 */
function insertComponent(editor: Editor, declaration: ComarkComponentDeclaration, state: () => EditorState, chain: ChainedCommands): boolean {
  if (inTableCell(state())) {
    return false
  }
  const { $from } = state().selection
  const blockStart = $from.depth > 0 ? $from.before() : $from.pos
  const node = insertedComponentNode(declaration, insertContextOfEditor(editor))
  // An empty line is replaced, so no empty paragraph is left above the component.
  const onEmptyLine = $from.depth > 0 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0
  const withContent = onEmptyLine
    ? chain.insertContentAt({ from: $from.before(), to: $from.after() }, node)
    : chain.insertContent(node)
  const inserted = withContent.setMeta(insertedComponentMeta, declaration.tag).run()
  if (!inserted) {
    return false
  }
  const pos = findComponentPosFrom(state().doc, declaration.tag, blockStart)
  const firstField = declaration.propsEditedInPlace[0]
  if (pos !== null && firstField) {
    focusComponentField(editor.view, pos, firstField)
  }
  return true
}

/** Inserts a block component at the caret and puts the focus into its first field, or its body without one. */
export function insertComponentAtCaret(editor: Editor, declaration: ComarkComponentDeclaration): boolean {
  return insertComponent(editor, declaration, () => editor.state, editor.chain().focus())
}

/** The block component a textblock sits in as a direct child, with its position. */
function enclosingComponent(state: EditorState): { node: PmNode, pos: number, declaration: ComarkComponentDeclaration, index: number } | null {
  const { $from } = state.selection
  if ($from.depth < 2) {
    return null
  }
  const node = $from.node(-1)
  const declaration = comarkComponentDeclarations[node.type.name]
  if (!declaration || declaration.inline || !declaration.slot) {
    return null
  }
  return { node, pos: $from.before(-1), declaration, index: $from.index(-1) }
}

/** Whether the caret is on the first line of its textblock. */
function onFirstLine(view: EditorView): boolean {
  const { $head } = view.state.selection
  return Math.abs(view.coordsAtPos($head.pos).top - view.coordsAtPos($head.start()).top) < 2
}

/** ArrowUp on the body's first line: into the component's first field. */
function moveUpIntoFirstField(editor: Editor): boolean {
  const { selection } = editor.state
  if (!selection.empty) {
    return false
  }
  const component = enclosingComponent(editor.state)
  const firstField = component?.declaration.propsEditedInPlace[0]
  if (!component || component.index !== 0 || !firstField || !onFirstLine(editor.view)) {
    return false
  }
  const field = fieldOfComponent(editor.view, component.pos, firstField)
  if (!field) {
    return false
  }
  focusTargetOfField(field).focus()
  return true
}

/** Shift+Tab in a body line: into the component's last field, as Shift+Tab walks the fields back. */
function moveBackIntoLastField(editor: Editor): boolean {
  const component = enclosingComponent(editor.state)
  const lastField = component?.declaration.propsEditedInPlace.at(-1)
  if (!component || !lastField) {
    return false
  }
  const field = fieldOfComponent(editor.view, component.pos, lastField)
  if (!field) {
    return false
  }
  focusTargetOfField(field).focus()
  return true
}

/** Whether the caret is on the last line of its textblock. */
function onLastLine(view: EditorView): boolean {
  const { $head } = view.state.selection
  return Math.abs(view.coordsAtPos($head.pos).bottom - view.coordsAtPos($head.end()).bottom) < 2
}

/**
 * ArrowDown on the last line of the block above a component: into the
 * component's first field, as ArrowUp from its body does. The browser would
 * put the caret into whichever field lies below it.
 */
function moveDownIntoFirstField(editor: Editor): boolean {
  const { selection, doc } = editor.state
  if (!selection.empty || selection.$head.depth < 1) {
    return false
  }
  const below = doc.resolve(selection.$head.after())
  const next = below.nodeAfter
  const firstField = next ? comarkComponentDeclarations[next.type.name]?.propsEditedInPlace[0] : undefined
  if (!next || !firstField || !onLastLine(editor.view)) {
    return false
  }
  const field = fieldOfComponent(editor.view, below.pos, firstField)
  if (!field) {
    return false
  }
  focusTargetOfField(field).focus()
  return true
}

/**
 * Backspace at the start of the body's first line: nothing. The default lifts
 * the line out and drops the component with its in-place fields.
 */
function keepComponentOnBackspace(editor: Editor): boolean {
  const { selection } = editor.state
  const component = enclosingComponent(editor.state)
  if (!selection.empty || !component || component.index !== 0) {
    return false
  }
  if (component.declaration.propsEditedInPlace.length === 0) {
    return false
  }
  return selection.$from.parentOffset === 0
}

/**
 * Enter on an empty last line of a component's body: the caret goes to a new
 * line below the component. The line is dropped unless it is the body's only one.
 */
function leaveComponentBody(editor: Editor): boolean {
  const { selection } = editor.state
  const component = enclosingComponent(editor.state)
  if (!selection.empty || !component) {
    return false
  }
  const paragraph = selection.$from.parent
  const isLastLine = component.index === component.node.childCount - 1
  if (paragraph.type.name !== 'paragraph' || paragraph.content.size > 0 || !isLastLine) {
    return false
  }
  const tr = editor.state.tr
  if (component.index > 0) {
    const lineStart = selection.$from.before()
    tr.delete(lineStart, lineStart + paragraph.nodeSize)
  }
  const after = component.pos + tr.doc.nodeAt(component.pos)!.nodeSize
  tr.insert(after, editor.state.schema.nodes.paragraph!.create())
  tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView()
  editor.view.dispatch(tr)
  return true
}

/** An input rule per component shortcut: a paragraph holding only the shortcut, then a space, becomes the component. */
function componentShortcutInputRules(editor: Editor): InputRule[] {
  return listBlockComponentDeclarations().flatMap((declaration) => {
    const shortcut = declaration.shortcut
    if (!shortcut) {
      return []
    }
    const escaped = shortcut.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return [new InputRule({
      find: new RegExp(`^${escaped}\\s$`),
      handler: ({ state, range, chain }) => {
        const $from = state.doc.resolve(range.from)
        const wholeLine = $from.parentOffset === 0 && range.to === $from.end()
        if ($from.parent.type.name !== 'paragraph' || !wholeLine) {
          return null
        }
        if (!insertComponent(editor, declaration, () => state, chain().deleteRange(range))) {
          return null
        }
      },
    })]
  })
}

/** The keys, shortcuts and hints of the components' bodies around their fields. */
export const ComponentFields = Extension.create({
  name: 'okbComponentFields',
  priority: 200,

  /**
   * - ArrowUp / ArrowDown: into a component's first field.
   * - Enter on an empty last line: out of the component.
   * - Every key tiptap maps to Backspace, at the body's start: keeps the component.
   * - Shift+Tab in the body: into the last field.
   */
  addKeyboardShortcuts() {
    const backspaceKeys = ['Backspace', 'Mod-Backspace', 'Shift-Backspace']
    if (isiOS() || isMacOS()) {
      backspaceKeys.push('Alt-Backspace', 'Ctrl-h')
    }
    return {
      ArrowUp: ({ editor }) => moveUpIntoFirstField(editor),
      ArrowDown: ({ editor }) => moveDownIntoFirstField(editor),
      Enter: ({ editor }) => leaveComponentBody(editor),
      ...Object.fromEntries(backspaceKeys.map(key => [key, ({ editor }: { editor: Editor }) => keepComponentOnBackspace(editor)])),
      'Shift-Tab': ({ editor }) => moveBackIntoLastField(editor),
    }
  },

  /** The components' shortcuts, e.g. `<>` and a space for a decision. */
  addInputRules() {
    return componentShortcutInputRules(this.editor)
  },

  /** TipTap's `Placeholder`, marking every empty line; CSS shows a body hint on a component's only one. */
  addExtensions() {
    return [Placeholder.configure({ includeChildren: true, showOnlyCurrent: false, placeholder: '', emptyNodeClass: EMPTY_LINE_CLASS })]
  },
})
