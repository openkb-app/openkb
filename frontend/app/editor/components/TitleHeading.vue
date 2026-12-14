<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { useI18n } from 'vue-i18n'
import { TITLE_KEY } from '#shared/entity-fields'
import { reviewLabels, reviewPills, type ReviewMark } from '~/editor/review-model'
import type { FrontmatterFormApi } from '~/composables/useFrontmatterForm'
import type { ReviewStep } from '#shared/page-blocks'

/**
 * The page title, editable in place at the top of the document.
 *
 * It is a textarea above the ProseMirror root, not a node in it: the title is
 * a node field, so the editor holds no block for it, it wears no block chrome
 * and there is nothing in the document to delete or duplicate. The `# <title>`
 * line a write stores carries a block id all the same — the lead section's
 * anchor, which no block operation can name.
 * It writes the same `fields` Y.Map binding the Details panel writes, so the
 * two stay in step and peers see the rename live.
 *
 * A hidden copy of the text sets the height, in the same grid cell — so the
 * box is the read view's H1 to the pixel, and grows with a wrapped title
 * without measuring anything.
 *
 * A rename is a review item like a block's text, so the heading carries the
 * same pills and the same sign-off control (ADR 0017).
 */
const props = defineProps<{
  frontmatter: FrontmatterFormApi
  /** Shown until the session's field map is seeded. */
  fallback: string
  /** The document below, for the caret to carry on into. */
  editor: Editor | null
  /** What the sidecar says about the title, or null when it owes nothing. */
  review?: ReviewMark | null
}>()

const emit = defineEmits<{ approve: [ReviewStep] }>()

const { t } = useI18n()

/** The same pills a pending block draws, about the title instead. */
const reviewText = computed(() => reviewLabels(t))
const pills = computed(() => (props.review ? reviewPills(reviewText.value, props.review) : []))

/** Shape beside colour, the same glyphs the margin pills carry. */
const GLYPH: Record<string, string> = {
  'reviewable': '\u25CF',
  'awaiting-others': '\u25CB',
  'unattributed': '?',
  'reviewed': '\u2713',
  'agent': '\u25C6',
}

/** Keeps the hidden copy one line tall while the title is empty. */
const HEIGHT_KEEPER = '\u200B'

const input = ref<HTMLTextAreaElement | null>(null)

/**
 * A title is one line: a pasted newline would spill the rest of it into the
 * body, under the heading's block id. Only a paste can bring one, so typing
 * keeps the spaces it puts in.
 */
function oneLine(value: string): string {
  return value.includes('\n') ? value.replace(/\s*\n\s*/g, ' ').trim() : value
}

const title = computed({
  get: () => props.frontmatter.seeded.value
    ? String(props.frontmatter.field(TITLE_KEY).value ?? '')
    : props.fallback,
  set: (value) => {
    // Before the seed the value on screen is the page's own title, not the
    // session's — writing then would be typing over a field nobody has read.
    if (!props.frontmatter.seeded.value) return
    const next = oneLine(value)
    props.frontmatter.field(TITLE_KEY).value = next
    // Vue repaints what changed: a paste normalised back to the title already
    // held would leave its line break on screen.
    if (next !== value && input.value) input.value.value = next
  },
})

/** What the commit path's 422 mapping said about the title, if anything. */
const errors = computed(() => props.frontmatter.errors.value[TITLE_KEY] ?? [])

/** Enter belongs to the body: a title is one line, and the caret carries on. */
function toBody(): void {
  props.editor?.commands.focus('start')
}
</script>

<template>
  <!-- Still the page's heading, and named by the value the textbox holds: a
       heading takes an embedded control's value as its accessible name. -->
  <h1 class="mb-3 grid text-[26px] font-bold leading-[1.15] tracking-tight text-highlighted sm:text-[34px]">
    <span aria-hidden="true" class="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words">{{ title }}{{ HEIGHT_KEEPER }}</span>
    <textarea
      ref="input"
      v-model="title"
      rows="1"
      :aria-label="t('editor.title.label')"
      data-testid="editor-title"
      :readonly="!frontmatter.seeded.value"
      :aria-invalid="errors.length > 0"
      :aria-describedby="errors.length ? 'editor-title-error' : undefined"
      class="col-start-1 row-start-1 resize-none overflow-hidden rounded-sm border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--ui-primary)"
      :class="errors.length ? 'text-error' : ''"
      @focusin="frontmatter.focusField(TITLE_KEY)"
      @focusout="frontmatter.focusField(null)"
      @keydown.enter.prevent="toBody"
    />
    <span v-if="errors.length" id="editor-title-error" class="mt-1 block text-[11px] font-medium text-error">
      {{ errors.join(' ') }}
    </span>
    <!-- Under the heading rather than in its grid cell: the two cells hold the
         textbox and its height-setting copy, and a third would overlap them.
         Always shown, unlike a block's — the heading has no margin line to
         open on hover, and the pill is the only thing that says the rename is
         being held. -->
    <span
      v-if="pills.length > 0"
      class="okb-title-review"
      data-testid="editor-title-review"
    >
      <span v-for="pill in pills" :key="pill.label" class="okb-title-review-pair">
        <!-- The words are real text here, unlike the margin pill a block
             draws: that one sits inside its block, where text would join the
             block's own. The glyph says in shape what the colour says. -->
        <span
          :id="`okb-title-pill-${pill.tone}`"
          :class="`okb-review-pill okb-review-pill--${pill.tone}`"
        >
          <span aria-hidden="true">{{ GLYPH[pill.tone] }}</span>
          {{ pill.label }}
        </span>
        <span
          v-if="pill.approve?.refusal"
          :id="`okb-title-why-${pill.tone}`"
          class="sr-only"
        >{{ pill.approve.refusal }}</span>
        <button
          v-if="pill.approve"
          type="button"
          :class="`okb-review-approve okb-review-approve--${pill.tone}`"
          :aria-label="pill.approve.label"
          :aria-describedby="pill.approve.refusal
            ? `okb-title-pill-${pill.tone} okb-title-why-${pill.tone}`
            : `okb-title-pill-${pill.tone}`"
          :aria-disabled="pill.approve.refusal ? 'true' : undefined"
          :title="pill.approve.refusal ?? undefined"
          :data-testid="`editor-title-approve-${pill.approve.step}`"
          @click="pill.approve.refusal || emit('approve', pill.approve.step)"
        />
      </span>
    </span>
  </h1>
</template>

<style scoped>
/* The textbox is the heading: same face, same spacing, no chrome of its own. */
textarea {
  font: inherit;
  letter-spacing: inherit;
  color: inherit;
}
</style>

<style>
@reference "../../assets/css/main.css";

/* The title's review pills.

   A rename is a review item like a block's text, so the heading carries the
   same pill and the same checkmark. The heading sits above the editor surface
   and has no margin line to open on hover, so they are drawn in the flow under
   it and are always visible. The tones are set here as well: the editor's review
   rules in main.css are scoped to the ProseMirror root, which this is outside of. */
.okb-title-review {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-block-start: 0.375rem;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.35;
}
.okb-title-review-pair {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.okb-title-review .okb-review-pill {
  padding: 0 0.4375rem;
  border-radius: 999px;
  white-space: nowrap;
  display: inline-flex;
  gap: 0.25rem;
  color: var(--okb-review-ink);
  background: color-mix(in oklab, var(--okb-review-rule) 14%, var(--color-body-bg));
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--okb-review-rule) 35%, transparent);
}
.okb-title-review .okb-review-approve {
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  inline-size: 1.875rem;
  block-size: 1.875rem;
  border-radius: var(--ui-radius);
  font-size: 1.125rem;
  line-height: 1;
  color: var(--okb-review-ink);
  background: var(--color-body-bg);
  box-shadow: inset 0 0 0 2px var(--okb-review-rule);
}
.okb-title-review .okb-review-approve::before {
  content: "\2714\FE0E";
}
.okb-title-review .okb-review-approve:not([aria-disabled="true"]):hover {
  background: color-mix(in oklab, var(--okb-review-rule) 30%, var(--color-body-bg));
}
.okb-title-review .okb-review-approve[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
}
.okb-title-review .okb-review-approve:focus-visible {
  outline: 2px solid var(--okb-review-ink);
  outline-offset: 1px;
}
.okb-title-review :is(.okb-review-pill--reviewed) {
  --okb-review-rule: var(--okb-verified);
  --okb-review-ink: var(--ui-success);
}
.okb-title-review :is(.okb-review-pill--reviewable, .okb-review-approve--reviewable) {
  --okb-review-rule: var(--okb-pending);
  --okb-review-ink: var(--ui-warning);
}
.okb-title-review :is(.okb-review-pill--awaiting-others, .okb-review-approve--awaiting-others) {
  --okb-review-rule: var(--okb-peer-wait-rule);
  --okb-review-ink: var(--okb-peer-wait);
}
.okb-title-review :is(.okb-review-pill--unattributed, .okb-review-approve--unattributed) {
  --okb-review-rule: var(--color-error-500);
  --okb-review-ink: var(--ui-error);
}
.okb-title-review :is(.okb-review-pill--agent, .okb-review-approve--agent) {
  --okb-review-rule: var(--okb-agent);
  --okb-review-ink: var(--okb-agent-text);
}
</style>
