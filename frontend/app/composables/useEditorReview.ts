import type * as Y from 'yjs'
import type { Ref, UnwrapRef } from 'vue'
import type { Editor } from '@tiptap/core'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { useI18n } from 'vue-i18n'
import { runAfterTransactionsThatChange } from '~/editor/run-after-transaction'
import { refreshReviewMarks } from '~/editor/review-marks'
import { reviewAnswerFor, reviewLabels, signOffKey, type BulkSignOff, type ReviewAnswer } from '~/editor/review-model'
import { approvalStanding } from '~/editor/block-menu'
import {
  blockMetaRoot,
  NO_ACTOR_NAMES,
  readBlockMeta,
  type ActorNames,
  type BlockMetaMap,
  type Reviewer,
  type ReviewStep,
} from '#shared/page-blocks'
import type { LiveStatus } from '~/composables/useLiveCollab'

/** What the review part of an editor session reads from the session. */
export interface EditorReviewOptions {
  ydoc: Y.Doc
  provider: Ref<UnwrapRef<HocuspocusProvider> | null>
  liveStatus: Ref<LiveStatus>
  /** The awareness identity; its uid fills in after the session's awaits. */
  collabUser: { uid?: number }
  signedInUid: Ref<number | null>
  enforced: Ref<readonly ReviewStep[]>
  mayModerate: Ref<boolean>
  blockMetaNames: () => ActorNames | undefined
  editorRef: Ref<UnwrapRef<{ editor: Editor }> | null>
  caretBlockId: Ref<string | null>
  toast: ReturnType<typeof useToast>
}

/**
 * The review side of an editor session: the sidecar snapshot, sign-offs and
 * Drupal's answers to them.
 *
 * Registers lifecycle hooks, so it runs before the session's first await.
 */
export function useEditorReview(options: EditorReviewOptions) {
  const { ydoc, provider, liveStatus, collabUser, signedInUid, enforced, mayModerate, editorRef, caretBlockId, toast } = options
  const { t } = useI18n()

  /**
   * Who is reading: the account a review would be recorded against, and
   * whether it may moderate past the four-eyes rule (ADR 0002).
   *
   * Both only draw the affordance. Drupal authorizes the write.
   */
  const reviewer = computed<Reviewer>(() => ({
    uid: signedInUid.value,
    isAdmin: mayModerate.value,
  }))

  /**
   * The review sidecar as a reactive snapshot, shared by the gutter marks, the
   * Publish count and the review drawer.
   *
   * A ref, because nothing in Vue observes the Y.Map: the refresh below is the
   * one place a sidecar change becomes a render.
   */
  const blockMeta = ref<BlockMetaMap>({})
  // A sign-off given since the page loaded names a reviewer this may not know.
  const actorNames = computed(() => options.blockMetaNames() ?? NO_ACTOR_NAMES)

  /** Whether this reader sent a sign-off in this session. */
  const signedOff = ref(false)

  /**
   * An "approve all" waiting for Drupal's answer. Every later approval replaces
   * it, so one whose items all dropped out cannot claim a later answer.
   */
  let bulkPending: BulkSignOff | null = null

  /**
   * Sends sign-offs as one stateless message.
   *
   * The collab server records them under the socket's account and carries them
   * to Drupal in the checkpoint they trigger, so they land in one revision.
   * Drupal answers in `_meta.review`.
   */
  const sendSignOffs = (items: Array<{ item: string, step: ReviewStep }>): boolean => {
    if (!provider.value || liveStatus.value !== 'live') {
      // A stateless message on a dead socket is dropped without a word.
      toast.add({
        title: t('session.review.signOffNotSent'),
        description: t('session.review.signOffNotSentDescription'),
        icon: 'i-lucide-wifi-off',
        color: 'error',
      })
      return false
    }
    provider.value.sendStateless(JSON.stringify({ type: 'review.approve', items }))
    signedOff.value = true
    return true
  }

  /** Signs off one step of one review item. */
  const approveItem = (item: string, step: ReviewStep) => {
    if (sendSignOffs([{ item, step }])) bulkPending = null
  }

  /** Signs off a list at once; Drupal's answer comes back as one toast. */
  const approveAll = (items: Array<{ item: string, step: ReviewStep }>, waiting: number) => {
    if (sendSignOffs(items)) bulkPending = { keys: items.map(signOffKey), waiting }
  }

  /**
   * `step:item` keys Drupal refused this reader in this session. The bulk
   * control leaves them out until a later sign-off of the same key is taken.
   */
  const refusedSignOffs = ref<string[]>([])

  // Every peer sees the whole answer, so each entry is matched against this
  // client's account.
  const reviewMeta = ydoc.getMap('_meta')
  let lastReviewAt = 0

  /** Turns a new answer in `_meta.review` into refusals and toasts. */
  const onReviewAnswer = () => {
    const answer = reviewMeta.get('review') as ReviewAnswer | undefined
    const at = Number(answer?.at ?? 0)
    if (!answer || at <= lastReviewAt) return
    lastReviewAt = at
    const result = reviewAnswerFor(t, answer, collabUser.uid, refusedSignOffs.value, bulkPending)
    refusedSignOffs.value = result.refused
    bulkPending = result.bulk
    for (const spec of result.toasts) toast.add(spec)
  }
  onMounted(() => {
    // The answer outlives the session that earned it; taking its clock first
    // keeps an unrelated `_meta` write from re-raising an old refusal.
    lastReviewAt = Number((reviewMeta.get('review') as { at?: number } | undefined)?.at ?? 0)
    reviewMeta.observeDeep(onReviewAnswer)
  })
  onBeforeUnmount(() => reviewMeta.unobserveDeep(onReviewAnswer))

  /** Re-reads the sidecar and redraws the review marks. */
  const refreshMarks = () => {
    blockMeta.value = readBlockMeta(ydoc)
    const view = editorRef.value?.editor?.view
    if (view) refreshReviewMarks(view)
  }
  // A peer's sign-off changes the sidecar and not the document, so no editor
  // transaction redraws the marks.
  const stopRefreshingMarks = runAfterTransactionsThatChange(ydoc, blockMetaRoot(ydoc), refreshMarks)
  onBeforeUnmount(stopRefreshingMarks)

  // The policy can land after the editor is open; a stale `mayModerate` marks
  // an admin's own block as somebody else's to sign off.
  watch([enforced, mayModerate], refreshMarks)

  /**
   * Where the caret's block stands with the review policy. The block menu's
   * item reads the same standing over the same sidecar.
   */
  const reviewText = computed(() => reviewLabels(t))
  const caretStanding = computed(() => approvalStanding(
    reviewText.value,
    caretBlockId.value ? blockMeta.value[caretBlockId.value] : undefined,
    enforced.value,
    reviewer.value,
    actorNames.value,
  ))

  /**
   * Signs the local actor off on the caret's block, on the step it is pending
   * on. The toolbar's ✔ and the block menu's item both reach here.
   */
  function markSelectedBlockReviewed() {
    const editor = editorRef.value?.editor
    const step = caretStanding.value.step
    if (!editor || !step) return
    // The control already carries the refusal as its reason.
    if (caretStanding.value.refusal) return
    editor.chain().focus().approveBlockAtCursor(step).run()
  }

  return {
    reviewer,
    blockMeta,
    actorNames,
    signedOff,
    refusedSignOffs,
    approveItem,
    approveAll,
    caretStanding,
    markSelectedBlockReviewed,
  }
}
