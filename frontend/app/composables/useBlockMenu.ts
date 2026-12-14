import type { Ref, UnwrapRef } from 'vue'
import type { Editor } from '@tiptap/core'
import type { Node as ProseNode } from '@tiptap/pm/model'
import { mapEditorItems } from '@nuxt/ui/utils/editor'
import { blockMenuItems, blockMenuLabels, noBlockMenu, type BlockMenuNode } from '~/editor/block-menu'
import { comarkHandlers } from '~/editor/menu-items'
import type { ComposerTranslation } from 'vue-i18n'
import { caretInBlock } from '~/editor/cite-insert'
import { parseMarkdownToJson, serializeDocToMarkdown } from '#shared/comark/markdown-engine'
import { openThreads, type CommentThread } from '#shared/block-comments'
import { blockIdOf, type ActorNames, type BlockMetaMap, type Reviewer, type ReviewStep } from '#shared/page-blocks'

/** What the block menu reads from the editor session. */
export interface BlockMenuOptions {
  editorRef: Ref<UnwrapRef<{ editor: Editor }> | null>
  /** The top-level block the selection is in. */
  selectedBlock: () => { pos: number, node: ProseNode } | null
  blockMeta: Ref<BlockMetaMap>
  enforced: Ref<readonly ReviewStep[]>
  reviewer: Ref<Reviewer>
  actorNames: Ref<ActorNames>
  threads: Ref<CommentThread[]>
  markSelectedBlockReviewed: () => void
  commentOnSelection: () => void
  toast: ReturnType<typeof useToast>
  /** The session's `t`, taken before its first await. */
  t: ComposerTranslation
}

/**
 * The block menu on the drag handle: its open state, its items, and the block
 * actions behind them (cut, copy, paste, insert, cite).
 */
export function useBlockMenu(options: BlockMenuOptions) {
  const { editorRef, selectedBlock, blockMeta, enforced, reviewer, actorNames, threads, toast } = options
  const menuLabels = computed(() => blockMenuLabels(options.t))
  // Said when the system clipboard is out of reach, so the toast is honest.
  const offClipboard = () => ({ description: options.t('session.blockMenu.offClipboard') })

  /**
   * The block the drag handle last floated over, and the one its menu is open
   * on. Two refs: on its way to the open menu the pointer crosses other blocks.
   */
  const hoveredBlock = ref<BlockMenuNode | null>(null)
  const blockMenuAnchor = ref<BlockMenuNode | null>(null)
  const blockMenuOpen = ref(false)

  /**
   * What was last cut or copied here, as markdown. Paste falls back to it
   * where the browser gives no clipboard access.
   */
  const blockBuffer = ref<string | null>(null)

  /**
   * Takes the selected block as markdown, with its `{#id}`: what is pasted
   * carries the block's identity, its review and its comments.
   */
  async function takeBlock(): Promise<'none' | 'buffer' | 'clipboard'> {
    const node = selectedBlock()?.node
    if (!node) return 'none'
    const markdown = await serializeDocToMarkdown({ type: 'doc', content: [node.toJSON()] })
    blockBuffer.value = markdown
    try {
      await navigator.clipboard.writeText(markdown)
      return 'clipboard'
    }
    catch {
      return 'buffer'
    }
  }

  /** Copies the selected block. */
  async function copyBlock() {
    const taken = await takeBlock()
    if (taken === 'none') return
    toast.add({
      title: options.t('session.blockMenu.copied'),
      icon: 'i-lucide-clipboard-check',
      color: 'success',
      ...(taken === 'buffer' ? offClipboard() : {}),
    })
  }

  /**
   * Copies, then removes. The block is read again after the clipboard await:
   * focus and a peer's edit can both move it.
   */
  async function cutBlock() {
    const taken = await takeBlock()
    if (taken === 'none') return
    const block = selectedBlock()
    if (!block) return
    editorRef.value?.editor?.chain().focus()
      .deleteRange({ from: block.pos, to: block.pos + block.node.nodeSize })
      .run()
    toast.add({
      title: options.t('session.blockMenu.cut'),
      icon: 'i-lucide-scissors',
      color: 'success',
      ...(taken === 'buffer' ? offClipboard() : {}),
    })
  }

  /** The clipboard, or what this session last took when the browser refuses a read. */
  async function clipboardMarkdown(): Promise<string | null> {
    try {
      const text = await navigator.clipboard.readText()
      if (text.trim()) return text
    }
    catch {
      // No read permission (or no clipboard at all) — the buffer answers.
    }
    return blockBuffer.value
  }

  /** Puts the clipboard's markdown in as blocks of their own, below this one. */
  async function pasteBlockBelow() {
    const markdown = await clipboardMarkdown()
    if (!markdown?.trim()) {
      toast.add({ title: options.t('session.blockMenu.nothingToPaste'), icon: 'i-lucide-info' })
      return
    }
    const content = (await parseMarkdownToJson(markdown)).content
    if (!content?.length) return
    const editor = editorRef.value?.editor
    const block = selectedBlock()
    if (!editor || !block) return
    editor.chain().focus().insertContentAt(block.pos + block.node.nodeSize, content).run()
  }

  /**
   * A fresh block below this one, with the slash menu open on it.
   *
   * The `/` is typed into the focused editor after the menu is gone: only a
   * typed character activates the suggestion plugin, and a closing dropdown
   * takes the focus back to its trigger.
   */
  function insertBlockBelow() {
    runAfterMenuClose(() => {
      const editor = editorRef.value?.editor
      const block = selectedBlock()
      if (!editor || !block) return
      const at = block.pos + block.node.nodeSize
      editor.chain().focus()
        .insertContentAt(at, { type: 'paragraph' })
        .setTextSelection(at + 1)
        .insertContent('/')
        .run()
    })
  }

  /**
   * The citation picker, opened where the author was typing ({@link caretInBlock}),
   * else at the end of this block. Deferred like `insertBlockBelow`.
   */
  function citeFromBlockMenu() {
    runAfterMenuClose(() => {
      const editor = editorRef.value?.editor
      const block = selectedBlock()
      if (!editor || !block) return
      const at = caretInBlock(editor.state, block.pos) ?? block.pos + block.node.nodeSize - 1
      editor.chain().focus().setTextSelection(at).insertContent('[^').run()
    })
  }

  /**
   * Comment, deferred until the menu is gone: the focus a closing dropdown
   * hands back would dismiss the drawer the composer opens in.
   */
  function commentFromBlockMenu() {
    runAfterMenuClose(options.commentOnSelection)
  }

  /**
   * The open menu's items, resolved against the live editor by
   * `mapEditorItems`. A closed menu builds nothing: its `editor.can()` dry
   * runs would re-run on every transaction.
   *
   * Items act on the selection's position, which a peer's edit remaps.
   */
  const blockMenu = computed<ReturnType<typeof mapEditorItems>>((previous) => {
    // Closed: keep the last items for the dropdown's close animation.
    if (!blockMenuOpen.value) return previous ?? noBlockMenu(menuLabels.value)
    const editor = editorRef.value?.editor
    const anchor = blockMenuAnchor.value
    if (!editor || !anchor) return noBlockMenu(menuLabels.value)
    const block = selectedBlock()
    const id = block ? blockIdOf(block.node) : null
    return mapEditorItems(editor, blockMenuItems({
      block: { ...anchor, pos: block?.pos ?? anchor.pos },
      meta: id ? blockMeta.value[id] : undefined,
      steps: enforced.value,
      reviewer: reviewer.value,
      names: actorNames.value,
      openThreads: id ? openThreads(threads.value, id).length : 0,
    }, {
      cut: () => void cutBlock(),
      copy: () => void copyBlock(),
      paste: () => void pasteBlockBelow(),
      insertBelow: insertBlockBelow,
      cite: citeFromBlockMenu,
      review: options.markSelectedBlockReviewed,
      comment: commentFromBlockMenu,
    }, menuLabels.value), comarkHandlers)
  })

  /**
   * Pins the drag handle while its menu is open; it otherwise hides on a mouse
   * move off the block or a keypress.
   */
  function lockDragHandle(locked: boolean) {
    const view = editorRef.value?.editor?.view
    view?.dispatch(view.state.tr.setMeta('lockDragHandle', locked))
  }

  /**
   * Opens the menu on the block the handle is floating over, and selects it.
   *
   * The block comes from the handle's `hover` stream: a keyboard open produces
   * no click, so this is the only selection on that path.
   */
  function openBlockMenu() {
    const block = hoveredBlock.value
    afterMenuClose = null
    blockMenuAnchor.value = block
    blockMenuOpen.value = true
    if (!block) return
    editorRef.value?.editor?.commands.setNodeSelection(block.pos)
    lockDragHandle(true)
  }

  /**
   * Opens the same menu on the block holding the caret: the touch and keyboard
   * route, where no drag handle shows.
   */
  function openBlockMenuAtCursor() {
    const editor = editorRef.value?.editor
    const block = selectedBlock()
    afterMenuClose = null
    blockMenuOpen.value = true
    if (!editor || !block) {
      blockMenuAnchor.value = null
      return
    }
    blockMenuAnchor.value = {
      pos: block.pos,
      type: block.node.type.name,
      level: block.node.attrs?.level as number | undefined,
    }
    editor.commands.setNodeSelection(block.pos)
  }

  /** What to run once the menu is gone, for an item that leaves the caret in the editor. */
  let afterMenuClose: (() => void) | null = null

  /** Queues an action for when the menu has closed. */
  function runAfterMenuClose(action: () => void) {
    afterMenuClose = action
  }

  /**
   * Runs the queued action with the focus the closing menu would hand back to
   * its trigger. With nothing queued, focus returns to the trigger, which a
   * keyboard user leaving by Escape needs.
   */
  function onBlockMenuCloseAutoFocus(event: Event) {
    const action = afterMenuClose
    if (!action) return
    afterMenuClose = null
    event.preventDefault()
    action()
  }

  /** Closes the menu and releases the drag handle. */
  function closeBlockMenu() {
    blockMenuOpen.value = false
    lockDragHandle(false)
  }

  /**
   * Selects a whole block and leaves the focus in the editor; the gutter beside
   * a block runs this. Copy, cut and paste address a component block only as a
   * node selection.
   */
  function selectBlockAt(pos: number) {
    editorRef.value?.editor?.chain().setNodeSelection(pos).focus().run()
  }

  return {
    blockMenu,
    hoveredBlock,
    openBlockMenu,
    openBlockMenuAtCursor,
    closeBlockMenu,
    onBlockMenuCloseAutoFocus,
    selectBlockAt,
  }
}
