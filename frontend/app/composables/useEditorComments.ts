import type * as Y from 'yjs'
import type { Ref, UnwrapRef } from 'vue'
import type { Editor } from '@tiptap/core'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { useI18n } from 'vue-i18n'
import { runAfterTransactionsThatChange } from '~/editor/run-after-transaction'
import { refreshCommentMarks, type CommentDraft, type ShownThreads } from '~/editor/comment-marks'
import {
  commentsRoot,
  messageKey,
  mintCommentId,
  readThreads,
  recordCommentMessage,
  type CommentAssignee,
  type CommentMessage,
  type CommentThread,
} from '#shared/block-comments'
import type { Reviewer } from '#shared/page-blocks'
import type { LiveStatus } from '~/composables/useLiveCollab'

/**
 * How long a take waits after the server's acknowledgement for a refusal. The
 * refusal trails it by the server's deferred broadcast and REMOTE_BATCH_MS.
 */
const TAKE_SETTLE_MS = 1000
/** How long a take waits for the server to acknowledge it before giving up. */
const TAKE_SYNC_TIMEOUT_MS = 10_000

/** What the comment part of an editor session reads from the session. */
export interface EditorCommentsOptions {
  ydoc: Y.Doc
  provider: Ref<UnwrapRef<HocuspocusProvider> | null>
  liveStatus: Ref<LiveStatus>
  /** The awareness identity; its name fills in after the session's awaits. */
  collabUser: { name: string }
  reviewer: Ref<Reviewer>
  editorRef: Ref<UnwrapRef<{ editor: Editor }> | null>
  toast: ReturnType<typeof useToast>
}

/**
 * The comment threads of an editor session: the `comments` Y.Map as a reactive
 * snapshot, the draft being composed, and the writes into threads.
 *
 * Registers lifecycle hooks, so it runs before the session's first await.
 */
export function useEditorComments(options: EditorCommentsOptions) {
  const { ydoc, provider, liveStatus, collabUser, reviewer, editorRef, toast } = options
  const { t } = useI18n()

  /**
   * The last click on a block's comment badge. The drawer that opens on it
   * belongs to the page (useKbReviewGate).
   */
  const threadsShownFor = ref<ShownThreads | null>(null)
  const threads = ref<CommentThread[]>([])

  /** Re-reads the threads and redraws the comment marks. */
  const refreshComments = () => {
    threads.value = readThreads(ydoc)
    const view = editorRef.value?.editor?.view
    if (view) refreshCommentMarks(view)
  }
  // A peer's comment moves no document content, so no editor transaction
  // redraws its marks.
  const stopRefreshingComments = runAfterTransactionsThatChange(ydoc, commentsRoot(ydoc), refreshComments)
  onBeforeUnmount(stopRefreshingComments)

  /**
   * The thread being composed: a block and, for a passage, its range. Nothing
   * lands in the document until there is a message.
   */
  const commentDraft = ref<CommentDraft | null>(null)

  /** Writes one message into a thread, under a key of its own. */
  function writeMessage(
    blockId: string,
    threadId: string,
    said: Pick<CommentMessage, 'text' | 'anchor' | 'resolved' | 'assignee' | 'handling'>,
  ): string {
    const msgId = mintCommentId('m')
    recordCommentMessage(ydoc, blockId, threadId, msgId, {
      uid: reviewer.value.uid,
      name: collabUser.name,
      at: Date.now(),
      ...said,
    })
    return msgId
  }

  /**
   * Posts the drafted thread's opening message and clears the draft. An
   * assignment is a second message in the same transaction, so a watching
   * agent sees one event.
   */
  function postComment(text: string, assignee: CommentAssignee | null = null): void {
    const draft = commentDraft.value
    if (!draft || !text.trim()) return
    const threadId = mintCommentId('c')
    ydoc.transact(() => {
      writeMessage(draft.blockId, threadId, {
        text: text.trim(),
        ...(draft.anchor ? { anchor: draft.anchor } : {}),
      })
      if (assignee) writeMessage(draft.blockId, threadId, { assignee })
    })
    commentDraft.value = null
  }

  /** Adds a reply to an existing thread. */
  function replyToComment(blockId: string, threadId: string, text: string): void {
    if (!text.trim()) return
    writeMessage(blockId, threadId, { text: text.trim() })
  }

  /**
   * Resolves or reopens a thread. A message of its own, so a concurrent reply
   * and a resolve merge.
   */
  function setCommentResolved(blockId: string, threadId: string, resolved: boolean): void {
    writeMessage(blockId, threadId, { resolved })
  }

  /** Hands a thread to somebody, or to nobody; the latest such message wins. */
  function setCommentAssignee(
    blockId: string,
    threadId: string,
    assignee: CommentAssignee | null,
  ): void {
    writeMessage(blockId, threadId, { assignee })
  }

  /**
   * Takes a thread for this tab's AI assistant; returns the take's message id,
   * or null when the take did not hold. The collab server refuses a take while
   * another tab holds the thread, shortly after acknowledging the write.
   */
  async function takeForChat(blockId: string, threadId: string, tab: string): Promise<string | null> {
    const live = provider.value
    if (!live || liveStatus.value !== 'live') return null
    const msgId = writeMessage(blockId, threadId, { handling: { tab } })
    const synced = await new Promise<boolean>((resolve) => {
      if (!live.hasUnsyncedChanges) return resolve(true)
      const done = (ok: boolean) => {
        clearTimeout(timer)
        live.off('unsyncedChanges', settled)
        resolve(ok)
      }
      const settled = ({ number }: { number: number }) => {
        if (number === 0) done(true)
      }
      const timer = setTimeout(() => done(false), TAKE_SYNC_TIMEOUT_MS)
      live.on('unsyncedChanges', settled)
    })
    if (!synced) {
      // The take may still land later; withdraw it so it holds nothing.
      giveBackFromChat(blockId, threadId, msgId)
      return null
    }
    await new Promise(resolve => setTimeout(resolve, TAKE_SETTLE_MS))
    return commentsRoot(ydoc).has(messageKey(blockId, threadId, msgId)) ? msgId : null
  }

  /**
   * Gives back a thread the AI assistant took by deleting this tab's own take;
   * another tab's take stays live.
   */
  function giveBackFromChat(blockId: string, threadId: string, msgId: string): void {
    ydoc.transact(() => {
      commentsRoot(ydoc).delete(messageKey(blockId, threadId, msgId))
    })
  }

  /** Hands a thread the AI assistant left unanswered back to the reader, saying so in it. */
  function handBackFromChat(blockId: string, threadId: string, text: string): void {
    writeMessage(blockId, threadId, { text, assignee: { uid: reviewer.value.uid, name: collabUser.name } })
  }

  /**
   * Opens a comment thread on the selection, or on the block holding the
   * cursor. `blockPos` names the block beside the margin control. A container
   * block carries no id (comark 0.5), so it is refused.
   */
  function commentOnSelection(blockPos?: number) {
    const editor = editorRef.value?.editor
    if (!editor) return
    if (reviewer.value.uid == null) {
      toast.add({
        title: t('session.comments.notSignedIn'),
        description: t('session.comments.notSignedInDescription'),
        icon: 'i-lucide-lock',
        color: 'error',
      })
      return
    }
    // No `focus()`: the editor's focus lands a tick later and the non-modal
    // drawer with the composer reads it as outside interaction and closes.
    if (!editor.chain().commentOnSelection(blockPos).run()) {
      toast.add({
        title: t('session.comments.nothingToCommentOn'),
        description: t('session.comments.nothingToCommentOnDescription'),
        icon: 'i-lucide-info',
      })
    }
  }

  return {
    threads,
    threadsShownFor,
    commentDraft,
    commentOnSelection,
    postComment,
    replyToComment,
    setCommentResolved,
    setCommentAssignee,
    takeForChat,
    giveBackFromChat,
    handBackFromChat,
  }
}
