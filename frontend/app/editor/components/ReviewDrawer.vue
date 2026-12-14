<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import type { CommentThreadView, ReviewQueueRow, UnidentifiedRow } from '../review-model'
import type { CommentDraft, ShownThreads } from '../comment-marks'
import type { AssigneeCandidate } from '../comment-assignee'
import type { CommentAssignee } from '#shared/block-comments'
import type { ReviewStep } from '#shared/page-blocks'

/**
 * The frame the review surface gets below `lg`, where there is no side pane.
 * On a phone the sheet is the screen, so jumping to a block has to close it;
 * from `md` up it sits beside the page, non-modal, and stays open.
 */
const props = defineProps<{
  open: boolean
  queue: ReviewQueueRow[]
  threads: CommentThreadView[]
  commentDraft: CommentDraft | null
  threadsShownFor: ShownThreads | null
  assigneeCandidates: AssigneeCandidate[]
  me: CommentAssignee | null
  defaultAssignee?: CommentAssignee | null
  unidentified: UnidentifiedRow[]
  signedOff?: boolean
  refused?: readonly string[]
}>()

const emit = defineEmits<{
  'update:open': [boolean]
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

/** From `md` the sheet is a side panel, not the screen — no overlay, no trap. */
const isDesktop = useMediaQuery('(min-width: 768px)')

const open = computed({
  get: () => props.open,
  set: value => emit('update:open', value),
})

/** A block the sheet covers is only reachable once the sheet is gone. A row
 *  with no block in the document sends nobody anywhere, so the sheet stays. */
function jump(row: Pick<ReviewQueueRow, 'pos'>) {
  emit('jump', row)
  if (!isDesktop.value && row.pos !== null) open.value = false
}

function jumpToBlock(blockId: string) {
  emit('jump-block', blockId)
  if (!isDesktop.value) open.value = false
}
</script>

<template>
  <USlideover
    v-model:open="open"
    side="right"
    :title="t('review.drawer.title')"
    :description="t('review.drawer.description')"
    :modal="!isDesktop"
    :overlay="!isDesktop"
    :ui="{ content: 'w-full sm:w-[420px] sm:max-w-[92vw]' }"
  >
    <template #body>
      <EditorReviewPanel
        :queue="queue"
        :threads="threads"
        :comment-draft="commentDraft"
        :threads-shown-for="threadsShownFor"
        :assignee-candidates="assigneeCandidates"
        :me="me"
        :default-assignee="defaultAssignee"
        :unidentified="unidentified"
        :signed-off="signedOff"
        :refused="refused"
        @jump="jump"
        @approve="emit('approve', $event)"
        @approve-all="emit('approve-all', $event)"
        @jump-block="jumpToBlock"
        @post-comment="emit('post-comment', $event)"
        @discard-comment="emit('discard-comment')"
        @reply-comment="emit('reply-comment', $event)"
        @resolve-comment="emit('resolve-comment', $event)"
        @assign-comment="emit('assign-comment', $event)"
      />
    </template>
  </USlideover>
</template>
