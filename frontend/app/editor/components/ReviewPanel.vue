<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { changesLabel, isYours, itemName, reviewLabels, signableRows, type CommentThreadView, type ReviewQueueRow, type UnidentifiedRow, type WaitingState } from '../review-model'
import type { CommentDraft, ShownThreads } from '../comment-marks'
import type { AssigneeCandidate } from '../comment-assignee'
import type { CommentAssignee } from '#shared/block-comments'
import { REVIEW_STEPS, type ReviewStep } from '#shared/page-blocks'

/**
 * The one review surface beside the editor: what holds this page back from
 * publishing, and the notes on those same blocks — one list, since clearing
 * review debt and answering notes are one pass. Frameless: the page's side
 * pane renders it from `lg`, the slideover below that.
 */
const props = defineProps<{
  /** The blocks still owing a review, in document order. */
  queue: ReviewQueueRow[]
  /** Every comment thread on this document, oldest first. */
  threads: CommentThreadView[]
  /** The thread being composed, before it has anything to say. */
  commentDraft: CommentDraft | null
  /** The last press on a margin badge — the conversation to scroll to. */
  threadsShownFor: ShownThreads | null
  /** Who a comment can be handed to, in the order the picker offers them. */
  assigneeCandidates: AssigneeCandidate[]
  /** This session's own identity — what "assigned to you" is measured against. */
  me: CommentAssignee | null
  /** Who a new thread starts assigned to; null for nobody. */
  defaultAssignee?: CommentAssignee | null
  /** The blocks that carry no id, in document order — no sign-off clears them. */
  unidentified: UnidentifiedRow[]
  /** Whether this reader signed anything off in this session. */
  signedOff?: boolean
  /** `step:item` keys Drupal refused this reader in this session — never offered in bulk. */
  refused?: readonly string[]
}>()

const emit = defineEmits<{
  'jump': [Pick<ReviewQueueRow, 'pos'>]
  'approve': [{ item: string, step: ReviewStep }]
  'approve-all': [{ items: Array<{ item: string, step: ReviewStep }>, waiting: number }]
  'jump-block': [string]
  'post-comment': [{ text: string, assignee: CommentAssignee | null }]
  'discard-comment': []
  'reply-comment': [{ blockId: string, threadId: string, text: string }]
  'resolve-comment': [{ blockId: string, threadId: string, resolved: boolean }]
  'assign-comment': [{ blockId: string, threadId: string, assignee: CommentAssignee | null }]
}>()

const { t } = useI18n()

/**
 * The queue grouped under the step each block is waiting for. A block owing
 * both appears under both: they are answered by different people doing
 * different things, and one row would hide the second job behind the first.
 */
const groups = computed(() => REVIEW_STEPS
  .map(step => ({ step, rows: props.queue.filter(row => row.steps.includes(step)) }))
  .filter(group => group.rows.length > 0))

/**
 * The rows this reader can clear themselves — the only number in the queue
 * that names an action. The rest is waiting on other people, and an editor
 * who cannot tell the two apart finds out by refusal.
 */
const signable = computed(() => signableRows(props.queue, props.refused))

/** What "Approve all" sends: one sign-off per row and step. Drupal re-checks each. */
const signOffs = computed(() => signable.value.flatMap(row => row.steps.map(step => ({ item: row.item, step }))))

/** The changes owing a step this reader cannot sign off, incl. partly signable ones. */
const waitingOnOthers = computed(() => {
  const mine = new Map(signable.value.map(row => [row.item, row.steps.length]))
  return props.queue.filter(row => (mine.get(row.id) ?? 0) < row.steps.length).length
})

const confirmOpen = ref(false)
const warningId = useId()
const unidentifiedWarningId = useId()
const stepHeadingIdPrefix = useId()

/** Closes the dialog and sends the sign-offs it showed. */
function confirmSignOffAll() {
  confirmOpen.value = false
  if (signOffs.value.length > 0) {
    emit('approve-all', { items: signOffs.value, waiting: waitingOnOthers.value })
  }
}

// Resolved once, or per count: the queue changes while typing.
const labels = computed(() => ({
  /** What a row says about whose move it is — never colour alone. */
  rowState: {
    'reviewable': t('review.panel.rowState.reviewable'),
    'awaiting-others': t('review.panel.rowState.awaitingOthers'),
    'unattributed': t('review.panel.rowState.unattributed'),
  } satisfies Record<WaitingState, string>,
  emptyBlock: t('review.panel.emptyBlock'),
  moved: (label: string) => t('review.panel.moved', { label }),
  removed: (label: string) => t('review.panel.removed', { label }),
  review: reviewLabels(t),
}))
const unidentifiedCount = computed(() => props.unidentified.length)
const queueCount = computed(() => props.queue.length)
const signableCount = computed(() => signable.value.length)
const unidentifiedText = computed(() => t('review.panel.unidentified', unidentifiedCount.value))
const summaryText = computed(() => t('review.panel.summary', queueCount.value))
const reviewableText = computed(() => t('review.panel.reviewable', signableCount.value))
const signOffAllText = computed(() => props.signedOff
  ? t('review.panel.approveRemaining', { count: signableCount.value })
  : t('review.panel.approveAll', { count: signableCount.value }))
const confirmTitle = computed(() => t('review.panel.confirmTitle', { changes: changesLabel(t, signableCount.value) }))
const waitingText = computed(() => t('review.panel.waitingOnOthers', { changes: changesLabel(t, waitingOnOthers.value) }, waitingOnOthers.value))
const confirmText = computed(() => t('review.panel.confirm', { changes: changesLabel(t, signableCount.value) }))

/** A block reads as its first words — enough to recognise, short enough to scan. */
function excerpt(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return labels.value.emptyBlock
  return trimmed.length > 80 ? `${trimmed.slice(0, 79)}…` : trimmed
}

/**
 * How a row reads. A removed block and the title have no text in the document,
 * so they are named rather than quoted; a moved block reads the same as it did
 * and is told apart by what its row says (ADR 0017).
 */
function rowLabel(row: ReviewQueueRow): string {
  if (row.kind === 'block') return excerpt(row.text)
  if (row.kind === 'moved') return labels.value.moved(excerpt(row.text))
  return row.kind === 'field' ? itemName(labels.value.review, row.id) : labels.value.removed(itemName(labels.value.review, row.id))
}

/** The sign-off a row offers on one step, or undefined where it draws none. */
function approvalOn(row: ReviewQueueRow, step: ReviewStep) {
  return row.approvals.find(approval => approval.step === step)
}
</script>

<template>
  <div data-testid="review-panel">
    <!-- Shown up front: an id-less block has no review lane, so no sign-off
         clears it. Typing in it mints the id. -->
    <section v-if="unidentified.length > 0" class="mb-4">
      <p
        :id="unidentifiedWarningId"
        class="text-sm text-warning"
        data-testid="review-unidentified"
      >
        {{ unidentifiedText }}
      </p>
      <ul
        class="mt-1 flex flex-col gap-1"
        :aria-labelledby="unidentifiedWarningId"
      >
        <li v-for="block in unidentified" :key="block.pos">
          <UButton
            block
            color="neutral"
            variant="ghost"
            size="sm"
            class="min-w-0 justify-start text-left"
            :data-testid="`review-unidentified-${block.pos}`"
            @click="emit('jump', block)"
          >
            <span class="truncate">{{ excerpt(block.text) }}</span>
          </UButton>
        </li>
      </ul>
    </section>

    <!-- "Nothing is waiting", not "everything is signed off": a block nobody
         has changed carries no sign-off either, and it is on the page all the
         same. Saying otherwise would credit a review nobody gave. -->
    <p
      v-if="groups.length === 0 && unidentified.length === 0"
      class="text-sm text-muted"
      data-testid="review-queue-empty"
    >
      {{ t('review.panel.empty') }}
    </p>

    <template v-else-if="groups.length > 0">
      <p class="text-sm text-muted" data-testid="review-queue-summary">
        {{ summaryText }}
      </p>
      <!-- The line that answers "what can I do about it": the four-eyes rule
           means most of a queue is usually somebody else's move. -->
      <div class="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p class="text-sm text-highlighted" data-testid="review-queue-reviewable">
          {{ reviewableText }}
        </p>
        <UButton
          v-if="signable.length >= 2"
          icon="i-lucide-check-check"
          color="primary"
          variant="soft"
          size="sm"
          data-testid="review-sign-off-all"
          @click="confirmOpen = true"
        >
          {{ signOffAllText }}
        </UButton>
      </div>

      <!-- No close button, so the first focusable control is Cancel. -->
      <UModal
        v-model:open="confirmOpen"
        :title="confirmTitle"
        :close="false"
        :content="{ 'aria-describedby': warningId }"
      >
        <template #body>
          <div class="flex flex-col gap-3 text-sm" data-testid="review-sign-off-all-dialog">
            <UAlert
              :id="warningId"
              color="warning"
              variant="subtle"
              icon="i-lucide-triangle-alert"
              :title="t('review.panel.warningTitle')"
              :description="t('review.panel.warningDescription')"
              data-testid="review-sign-off-all-warning"
            />
            <p v-if="waitingOnOthers > 0" class="text-muted">
              {{ waitingText }}
            </p>
          </div>
        </template>
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              data-testid="review-sign-off-all-cancel"
              @click="confirmOpen = false"
            >
              {{ t('common.cancel') }}
            </UButton>
            <UButton
              icon="i-lucide-check-check"
              :disabled="signable.length === 0"
              data-testid="review-sign-off-all-confirm"
              @click="confirmSignOffAll"
            >
              {{ confirmText }}
            </UButton>
          </div>
        </template>
      </UModal>

      <section
        v-for="group in groups"
        :key="group.step"
        class="mb-4"
        :aria-labelledby="`${stepHeadingIdPrefix}-${group.step}`"
        :data-testid="`review-step-${group.step}`"
      >
        <h3
          :id="`${stepHeadingIdPrefix}-${group.step}`"
          class="mb-1 flex items-center gap-2 text-sm font-medium text-highlighted"
        >
          <UIcon
            :name="group.step === 'agent' ? 'i-lucide-sparkles' : 'i-lucide-users'"
            :class="group.step === 'agent' ? 'text-(--okb-agent-text)' : 'text-muted'"
            class="size-4"
            aria-hidden="true"
          />
          {{ labels.review.stepHeading[group.step] }} ({{ group.rows.length }})
        </h3>
        <ul class="flex flex-col gap-1">
          <li v-for="row in group.rows" :key="row.id" class="flex items-center gap-1">
            <UButton
              block
              color="neutral"
              variant="ghost"
              size="sm"
              class="min-w-0 justify-start text-left"
              :disabled="row.pos === null"
              :data-testid="`review-queue-${row.id}`"
              @click="emit('jump', row)"
            >
              <span class="flex min-w-0 flex-col">
                <span class="truncate">
                  <span
                    class="mr-1"
                    :class="isYours(row) ? 'text-warning' : 'text-muted'"
                    aria-hidden="true"
                  >{{ isYours(row) ? '●' : '○' }}</span>
                  {{ rowLabel(row) }}
                </span>
                <!-- A page file field's changes are what the reviewer signs off: in full. -->
                <span
                  v-if="row.kind === 'field' && row.text"
                  class="text-xs whitespace-normal break-words text-muted"
                  :data-testid="`review-queue-files-${row.id}`"
                >{{ row.text }}</span>
              </span>
              <span
                class="ml-auto shrink-0 text-xs"
                :class="isYours(row) ? 'text-highlighted' : 'text-muted'"
                :data-testid="`review-queue-state-${row.id}`"
              >{{ labels.rowState[row.state] }}</span>
            </UButton>
            <!-- A row with no block in the document has no margin pill to be
                 signed off from, so the sign-off is here. `aria-disabled`, not
                 `disabled`: a refused control keeps its tooltip and its place
                 in the tab order. -->
            <UButton
              v-if="row.pos === null && approvalOn(row, group.step)"
              icon="i-lucide-check"
              color="neutral"
              variant="ghost"
              size="sm"
              class="shrink-0"
              :aria-label="approvalOn(row, group.step)!.label"
              :aria-disabled="!!approvalOn(row, group.step)!.refusal"
              :title="approvalOn(row, group.step)!.refusal ?? undefined"
              :data-testid="`review-queue-approve-${row.id}`"
              @click="approvalOn(row, group.step)!.refusal || emit('approve', { item: row.id, step: group.step })"
            />
          </li>
        </ul>
      </section>
    </template>

    <hr class="my-4 border-default">

    <EditorCommentThreads
      :threads="threads"
      :draft="commentDraft"
      :shown-for="threadsShownFor"
      :candidates="assigneeCandidates"
      :me="me"
      :default-assignee="defaultAssignee"
      @post="emit('post-comment', $event)"
      @discard="emit('discard-comment')"
      @reply="emit('reply-comment', $event)"
      @resolve="emit('resolve-comment', $event)"
      @assign="emit('assign-comment', $event)"
      @jump="emit('jump-block', $event)"
    />
  </div>
</template>
