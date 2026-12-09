import type { Editor, ChainedCommands } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { ResolvedPos } from '@tiptap/pm/model'
import { createHandlers } from '@nuxt/ui/utils/editor'
import { handlersAnsweringThroughComputeds } from '~/editor/toolbar-answers'
import { insertPageFile, selectedEmbed } from '~/editor/page-file-insert'
import { recordLinkSelection } from '~/editor/doc-link-selection'
import { BUBBLE_REQUEST_KEY } from '~/editor/link-target'
import { hasMenuEntry, inTableCell, insertComponentAtCaret } from '~/editor/component-fields'
import { CITATION_TAG } from '#shared/utils/citations'
import { labelOfComarkComponent, listBlockComponentDeclarations } from '#shared/utils/comark-components'
import { FENCES, fenceFor } from '#shared/utils/fences'

interface ComponentCmd { component?: string }

interface FenceCmd { fence?: string }

interface EditorHandler {
  canExecute(editor: Editor, cmd?: unknown): boolean
  execute(editor: Editor, cmd?: unknown): ChainedCommands
  isActive(editor: Editor, cmd?: unknown): boolean
  isDisabled?(editor: Editor, cmd?: unknown): boolean
}

/**
 * The table operations, as TipTap command names. A comark table is a GFM
 * pipe table — one header row, one cell per column.
 */
type TableOp = 'addRowBefore' | 'addRowAfter' | 'deleteRow'
  | 'addColumnBefore' | 'addColumnAfter' | 'deleteColumn' | 'deleteTable'

/**
 * Table commands are TipTap-native (@tiptap/extension-table); Nuxt UI's
 * UEditor ships no `table` handler, so these wrap the extension's own
 * commands in the declarative handler shape. `canExecute` already returns
 * false outside a table for the row/column ops, which is what disables the
 * toolbar buttons. Nested tables don't exist in GFM, so insertion is
 * blocked inside a table.
 */
function tableOpHandler(fnName: TableOp): EditorHandler {
  return {
    canExecute: editor => editor.can()[fnName](),
    execute: editor => editor.chain().focus()[fnName](),
    isActive: () => false,
  }
}

interface TableBlockCmd { pos: number, op: TableOp }

/**
 * The caret goes into the table's last cell before the operation runs.
 * prosemirror-tables reads its target off a selection inside the table, and
 * the block menu opens with the table itself node-selected — which is also
 * what makes "below" and "right" append rather than land after the first row.
 */
function tableBlockChain(chain: ChainedCommands, editor: Editor, cmd: TableBlockCmd): ChainedCommands | null {
  const { doc } = editor.state
  // A peer transaction can shift the position out from under an open menu;
  // `nodeAt` throws past the end, and this runs inside the menu's computed.
  const node = cmd.pos >= 0 && cmd.pos < doc.content.size ? doc.nodeAt(cmd.pos) : null
  if (!node) return null
  return chain.setTextSelection(TextSelection.near(doc.resolve(cmd.pos + node.nodeSize - 1), -1).from)[cmd.op]()
}

const LIST_TYPES = ['bulletList', 'orderedList', 'taskList']

/**
 * GFM has no tables inside lists — a table swallowed into a list item
 * serializes to indented markdown that comark renders as literal text. When
 * `$pos` (default: the caret) sits in a list, the position after the
 * outermost enclosing list is where the table must go instead.
 */
export function posAfterEnclosingList(editor: Editor, $pos: ResolvedPos = editor.state.selection.$from): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    if (LIST_TYPES.includes($pos.node(depth).type.name)) return $pos.after(depth)
  }
  return null
}

/** Puts the caret in the block at `pos`, then applies the target's own command. */
function turnIntoChain(chain: ChainedCommands, editor: Editor, cmd: TurnIntoCmd): ChainedCommands {
  const op = TURN_INTO_OPS[cmd.target]
  if (!op) return chain
  const pos = Math.min(cmd.pos + 1, editor.state.doc.content.size)
  return op(chain.setTextSelection(pos), cmd.level)
}

/** The block shapes the block menu's "Turn into" offers, as chain steps. */
const TURN_INTO_OPS: Record<string, (chain: ChainedCommands, level?: number) => ChainedCommands> = {
  paragraph: chain => chain.setParagraph(),
  heading: (chain, level) => chain.toggleHeading({ level: (level ?? 2) as 1 | 2 | 3 }),
  bulletList: chain => chain.toggleBulletList(),
  orderedList: chain => chain.toggleOrderedList(),
  taskList: chain => chain.toggleTaskList(),
  blockquote: chain => chain.toggleBlockquote(),
  codeBlock: chain => chain.toggleCodeBlock(),
}

interface TurnIntoCmd { pos: number, target: string, level?: number }

export const comarkHandlers: Record<string, EditorHandler> = {
  /**
   * Re-shapes one block, named by position.
   *
   * Nuxt UI's own `heading`/`paragraph`/list handlers act on the selection,
   * and the block menu opens with the block NODE-selected — a shape
   * `setBlockType` will not apply to, so every target would offer itself
   * disabled. Putting the caret in the block first is what the same commands
   * need, and taking the position from the item rather than from the selection
   * is what keeps the offer and the action about the same block.
   */
  turnInto: {
    canExecute: (editor, cmd) => turnIntoChain(editor.can().chain(), editor, cmd as TurnIntoCmd).run(),
    execute: (editor, cmd) => turnIntoChain(editor.chain().focus(), editor, cmd as TurnIntoCmd),
    isActive: () => false,
  },
  table: {
    canExecute: editor => editor.can().insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    // insertTable is bare replaceSelectionWith at the caret (no placement
    // option), so with the caret in a list the handler lifts it out first:
    // an empty paragraph after the list, caret inside — replaceSelectionWith
    // then swallows the empty textblock, leaving the table right after the
    // list at the top level.
    execute: (editor) => {
      const chain = editor.chain().focus()
      const pos = posAfterEnclosingList(editor)
      if (pos !== null) {
        chain.insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1)
      }
      return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
    },
    isActive: editor => editor.isActive('table'),
    isDisabled: editor => editor.isActive('table'),
  },
  tableAddRowBefore: tableOpHandler('addRowBefore'),
  tableAddRowAfter: tableOpHandler('addRowAfter'),
  tableDeleteRow: tableOpHandler('deleteRow'),
  tableAddColumnBefore: tableOpHandler('addColumnBefore'),
  tableAddColumnAfter: tableOpHandler('addColumnAfter'),
  tableDeleteColumn: tableOpHandler('deleteColumn'),
  tableDeleteTable: tableOpHandler('deleteTable'),
  tableBlockOp: {
    canExecute: (editor, cmd) => tableBlockChain(editor.can().chain(), editor, cmd as TableBlockCmd)?.run() ?? false,
    execute: (editor, cmd) => tableBlockChain(editor.chain().focus(), editor, cmd as TableBlockCmd) ?? editor.chain(),
    isActive: () => false,
  },
  // A block component, inserted with its menu entry's attributes and body.
  comarkComponent: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor, cmd) => {
      const declaration = listBlockComponentDeclarations().find(d => d.tag === (cmd as ComponentCmd)?.component)
      if (declaration) {
        insertComponentAtCaret(editor, declaration)
      }
      return editor.chain()
    },
    isActive: (editor, cmd) => editor.isActive((cmd as ComponentCmd)?.component ?? ''),
    isDisabled: editor => inTableCell(editor.state),
  },
  // A fence component's block, started from its template so the preview has
  // something to draw.
  fence: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor, cmd) => {
      const fence = fenceFor((cmd as FenceCmd)?.fence)
      return editor.chain().focus().insertContent({
        type: 'codeBlock',
        attrs: { language: fence?.language ?? null },
        content: fence?.template ? [{ type: 'text', text: fence.template }] : [],
      })
    },
    isActive: (editor, cmd) => editor.isActive('codeBlock', { language: (cmd as FenceCmd)?.fence }),
  },
  // Types the `[[` the picker popover is keyed on (editor/components/
  // DocLinkMenu.vue), so the slash menu and the toolbar need no second opener.
  // The `[[` goes after a selection rather than over it, so the words stay on
  // screen while the picker is open; a pick replaces both with the link and
  // keeps the words as its label (editor/doc-link-selection.ts). On a caret the
  // link carries the target's own title.
  docLink: {
    canExecute: editor => editor.can().insertContent('[['),
    execute: (editor) => {
      const { from, to } = editor.state.selection
      if (from !== to) {
        recordLinkSelection(editor.state.doc.textBetween(from, to, ' '), to, { from, to })
      }
      return editor.chain().focus().setTextSelection(to).insertContent('[[')
    },
    isActive: editor => editor.isActive('docLink'),
  },
  // Opens the link bubble's URL field (editor/components/LinkTargetBubble.vue)
  // in place of UEditor's `prompt()` handler; empty on words without a link.
  link: {
    canExecute: editor => !editor.state.selection.empty || editor.isActive('link'),
    execute: (editor) => {
      const { from, to } = editor.state.selection
      return editor.chain().command(({ tr }) => {
        tr.setMeta(BUBBLE_REQUEST_KEY, { focus: 'url', from, to })
        return true
      })
    },
    isActive: editor => editor.isActive('link'),
    isDisabled: editor => editor.state.selection.empty && !editor.isActive('link'),
  },
  // Types the `[^` the same picker's citation mode is keyed on. A citation
  // carries no words of its own, so it goes after a selection rather than
  // over it.
  cite: {
    canExecute: editor => editor.can().insertContent('[^'),
    execute: editor => editor.chain().focus().setTextSelection(editor.state.selection.to).insertContent('[^'),
    isActive: editor => editor.isActive(CITATION_TAG),
  },
  // Replaces UEditor's built-in image handler (a bare URL prompt): opens the
  // picker to upload or choose a page file (ADR 0020). The picker and the
  // upload are async, so execute() captures the insert position and returns
  // an unmodified chain; insertPageFile follows the position until the file
  // lands. Like tables, images and attachments are lifted out of lists.
  image: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor) => {
      void insertPageFile(editor, 'image', posAfterEnclosingList(editor) ?? editor.state.selection.to)
      return editor.chain()
    },
    isActive: editor => editor.isActive('image'),
  },
  attachment: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor) => {
      void insertPageFile(editor, 'file', posAfterEnclosingList(editor) ?? editor.state.selection.to)
      return editor.chain()
    },
    isActive: editor => editor.isActive('attachment'),
  },
  htmlEmbed: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor) => {
      void insertPageFile(editor, 'html', posAfterEnclosingList(editor) ?? editor.state.selection.to)
      return editor.chain()
    },
    isActive: editor => editor.isActive('embed'),
  },
  pdfEmbed: {
    canExecute: editor => editor.can().insertContent(''),
    execute: (editor) => {
      void insertPageFile(editor, 'pdf', posAfterEnclosingList(editor) ?? editor.state.selection.to)
      return editor.chain()
    },
    isActive: editor => editor.isActive('embed'),
  },
}

/** The slash-menu rows of the block components, in tag order; an editor part's `menu: false` leaves one out. */
function componentMenuItems() {
  return listBlockComponentDeclarations()
    .filter(hasMenuEntry)
    .map(declaration => ({
      kind: 'comarkComponent',
      component: declaration.tag,
      label: labelOfComarkComponent(declaration),
      icon: declaration.icon ?? 'i-lucide-box',
      description: declaration.description ?? '',
    }))
}

/**
 * The handler map of every toolbar and menu: Nuxt UI's own handlers plus
 * comarkHandlers, their state questions answered through computeds.
 */
export const editorHandlers = handlersAnsweringThroughComputeds({ ...createHandlers(), ...comarkHandlers })

/**
 * Every block the editor inserts, in one list — the slash menu renders it and
 * so does the formatting toolbar's (+) menu, so the two never drift. `kind`
 * routes a row through the editor handler map (createHandlers +
 * comarkHandlers); a `type: 'label'` row heads the group under it.
 */
export const slashItems = [[
  { type: 'label', label: 'Text' },
  { kind: 'heading', level: 2, label: 'Heading 2', icon: 'i-lucide-heading-2', description: 'Section heading' },
  { kind: 'heading', level: 3, label: 'Heading 3', icon: 'i-lucide-heading-3', description: 'Sub-section heading' },
  { kind: 'bulletList', label: 'Bullet list', icon: 'i-lucide-list', description: 'Unordered list' },
  { kind: 'orderedList', label: 'Ordered list', icon: 'i-lucide-list-ordered', description: 'Numbered list' },
  { kind: 'taskList', label: 'Task list', icon: 'i-lucide-list-todo', description: 'Checklist with checkboxes' },
  { kind: 'table', label: 'Table', icon: 'i-lucide-table', description: '3×3 table with header row' },
  { kind: 'codeBlock', label: 'Code block', icon: 'i-lucide-code', description: 'Fenced code block' },
  { kind: 'horizontalRule', label: 'Horizontal rule', icon: 'i-lucide-minus', description: 'Divider line' },
  { kind: 'image', label: 'Image', icon: 'i-lucide-image', description: 'Upload an image or choose one you have' },
  { kind: 'attachment', label: 'File', icon: 'i-lucide-paperclip', description: 'Upload a file or choose one you have' },
  { kind: 'docLink', label: 'Link to a page', icon: 'i-lucide-file-symlink', description: 'Link to another page or one of its blocks' },
  { kind: 'cite', label: 'Cite a source', icon: 'i-lucide-quote', description: 'Cite the page or block this text comes from' },
  { type: 'label', label: 'Comark' },
  ...componentMenuItems(),
  ...FENCES.map(fence => ({ kind: 'fence', fence: fence.language, label: fence.label, icon: fence.icon, description: fence.description })),
  { type: 'label', label: 'Embed' },
  { kind: 'htmlEmbed', label: 'HTML embed', icon: 'i-lucide-file-code', description: 'Show an HTML file in the page, sandboxed' },
  { kind: 'pdfEmbed', label: 'PDF embed', icon: 'i-lucide-file-text', description: 'Show a PDF in the page' },
]]

/**
 * The slash menu's rows at the caret. A row its handler disables there is
 * left out: the suggestion menu shows a disabled row greyed, but Enter still
 * runs it.
 */
export function slashItemsAtCaret(editor: Editor) {
  return slashItems.map(group => group.filter((item) => {
    const handler = 'kind' in item && item.kind ? editorHandlers[item.kind] : undefined
    return !handler?.isDisabled?.(editor, item)
  }))
}

/**
 * The (+) menu on the formatting toolbar: the slash menu's list as a dropdown,
 * so neither surface holds a list of its own. The session adds the `content`
 * hook that keeps the caret in the editor once the menu closes.
 */
export const insertToolbarItem = {
  icon: 'i-lucide-plus',
  tooltip: { text: 'Insert block' },
  'aria-label': 'Insert block',
  items: slashItems,
}

/**
 * The row and column operations, in the order every table surface offers
 * them. One list, so the toolbar dropdown, the bubble group and the block
 * menu never drift. `op` is the TipTap command name the block menu runs
 * against a position; `kind` the handler the other two dispatch by.
 */
export const tableOpItems = [
  { kind: 'tableAddRowBefore', op: 'addRowBefore', label: 'Add row above', icon: 'i-lucide-between-horizontal-start' },
  { kind: 'tableAddRowAfter', op: 'addRowAfter', label: 'Add row below', icon: 'i-lucide-between-horizontal-end' },
  { kind: 'tableDeleteRow', op: 'deleteRow', label: 'Delete row', icon: 'i-lucide-rows-3' },
  { kind: 'tableAddColumnBefore', op: 'addColumnBefore', label: 'Add column left', icon: 'i-lucide-between-vertical-start' },
  { kind: 'tableAddColumnAfter', op: 'addColumnAfter', label: 'Add column right', icon: 'i-lucide-between-vertical-end' },
  { kind: 'tableDeleteColumn', op: 'deleteColumn', label: 'Delete column', icon: 'i-lucide-columns-3' },
] as const satisfies ReadonlyArray<{ kind: string, op: TableOp, label: string, icon: string }>

/** The contextual table controls — a dropdown on the formatting toolbar. */
export const tableToolbarItem = {
  label: 'Table',
  icon: 'i-lucide-table',
  tooltip: { text: 'Table' },
  items: [
    { kind: 'table', label: 'Insert table', icon: 'i-lucide-table' },
    ...tableOpItems.map(({ kind, label, icon }) => ({ kind, label, icon })),
    { kind: 'tableDeleteTable', label: 'Delete table', icon: 'i-lucide-trash-2' },
  ],
}

/** The same operations as the bubble toolbar's icon-only group. */
export const tableBubbleItems = tableOpItems.map(({ kind, icon, label }) => ({
  kind,
  icon,
  'aria-label': label,
  tooltip: { text: label },
}))

/**
 * Undo and redo: the Y.js UndoManager's, so they undo only this user's own
 * changes. StarterKit's history is off, so no second history competes.
 */
export const historyItems = [
  [
    { kind: 'undo', icon: 'i-lucide-undo-2', 'aria-label': 'Undo', tooltip: { text: 'Undo' } },
    { kind: 'redo', icon: 'i-lucide-redo-2', 'aria-label': 'Redo', tooltip: { text: 'Redo' } },
  ],
]

/** The toolbar marks that survive the tightest collapse (B · I · ＋). */
export const toolbarMarkItems = [
  { kind: 'mark', mark: 'bold', icon: 'i-lucide-bold', 'aria-label': 'Bold', tooltip: { text: 'Bold' } },
  { kind: 'mark', mark: 'italic', icon: 'i-lucide-italic', 'aria-label': 'Italic', tooltip: { text: 'Italic' } },
]

/** The toolbar half that yields first: headings, lists, quote, image, table. */
export const toolbarExtendedItems = [
  [
    { kind: 'heading', level: 2, icon: 'i-lucide-heading-2', 'aria-label': 'Heading 2', tooltip: { text: 'Heading 2' } },
    { kind: 'bulletList', icon: 'i-lucide-list', 'aria-label': 'Bullet list', tooltip: { text: 'Bullet list' } },
    { kind: 'blockquote', icon: 'i-lucide-quote', 'aria-label': 'Quote', tooltip: { text: 'Quote' } },
  ],
  [
    { kind: 'image', icon: 'i-lucide-image', 'aria-label': 'Insert image', tooltip: { text: 'Insert image' } },
    { kind: 'attachment', icon: 'i-lucide-paperclip', 'aria-label': 'Insert file', tooltip: { text: 'Insert file' } },
  ],
  [tableToolbarItem],
]

/**
 * The extended set as one dropdown, for a row too short to lay it out. Table
 * actions are spread in flat, so every command is one click deep.
 */
export const toolbarOverflowItems = [
  [{
    icon: 'i-lucide-ellipsis',
    'aria-label': 'More formatting',
    tooltip: { text: 'More formatting' },
    items: toolbarExtendedItems.flat().flatMap(item =>
      ('items' in item ? item.items : [{ ...item, label: item['aria-label'] }])),
  }],
]

/** The image bubble's width presets: percent of the column, `null` = natural size. */
export const IMAGE_SIZES: { label: string, width: number | null }[] = [
  { label: 'Original size', width: null },
  { label: 'Small (25%)', width: 25 },
  { label: 'Medium (50%)', width: 50 },
  { label: 'Large (75%)', width: 75 },
  { label: 'Full width', width: 100 },
]

/** The image bubble's Size menu; it acts on the image selected when an item is picked. */
export function imageSizeItem(image: { width: number | null }, editor: () => Editor | undefined) {
  return {
    icon: 'i-lucide-scaling',
    'aria-label': 'Size',
    tooltip: { text: 'Size' },
    items: IMAGE_SIZES.map(({ label, width }) => ({
      label,
      type: 'checkbox' as const,
      checked: image.width === width,
      onSelect: () => {
        const live = editor()
        const now = live && selectedEmbed(live.state)
        if (live && now?.type === 'image') live.chain().focus().setNodeSelection(now.pos).updateAttributes('image', { width }).run()
      },
    })),
  }
}
