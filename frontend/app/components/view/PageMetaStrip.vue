<script setup lang="ts">
// Top meta crumb row: document-type pill, skill badge, unreviewed agent text
// badge · last-updated · .md
// link + copy.
//
// `typeLabel` is the label of the page's type, as the schema names it;
// `changed` is the node's own timestamp. The moderation state
// deliberately does not appear here — the workflow badge and its transitions
// are one control (OKB-84), not a second status pill.
//
// The Vue imports are explicit, not auto-imported: the component is rendered
// by its own vitest suite outside a Nuxt app.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { absoluteDate, changedToMs, lastUpdatedLabel } from '#shared/utils/kb-meta'
import { okfMarkdownHref } from '#shared/utils/export-name'
import type { AgentTextState } from '#shared/page-blocks'

const props = defineProps<{
  typeLabel?: string
  changed?: string | number
  rawHref?: string
  /**
   * The working copy's markdown, serialized on demand. Set in edit mode, where
   * the reader expects the document being edited: the published `.md` has no
   * address for it, so the link is left out and the copy reads this instead.
   */
  workingCopy?: () => Promise<string>
  /**
   * Whether the values shown here are editable — set in edit mode, where the
   * Details form owns them and the pill is the way into it.
   */
  editable?: boolean
  /** Whether agents get the page as a skill. */
  skill?: boolean
  /** How much of the page is agent text no person reviewed. */
  agentText?: AgentTextState
}>()

const emit = defineEmits<{
  /** Edit one frontmatter field, by its key. Only fired while `editable`. */
  editField: [key: string]
}>()

const { t, locale } = useI18n()
const changedMs = computed(() => changedToMs(props.changed))

const now = useKbNow()

const updatedLabel = computed(() => lastUpdatedLabel(changedMs.value, now.value, locale.value, t('time.justNow')))
const updatedTitle = computed(() => absoluteDate(changedMs.value) ?? undefined)

// The `.md` link opens the page as OKF Markdown, the copy takes the same text.
// Both sit here rather than in the page menu, which read-only sessions never get.
const okfHref = computed(() => props.rawHref && okfMarkdownHref(props.rawHref))
const { copy: copyPublished, copying } = useCopyMarkdown(() => okfHref.value)
const { copy: copyPlain } = useCopyText()

const copyLabel = computed(() =>
  props.workingCopy ? t('page.metaStrip.copyWorkingCopy') : t('page.metaStrip.copy'),
)

/** Copies the working copy as markdown when there is one, else the published page. */
async function copyMarkdown() {
  if (props.workingCopy) return copyPlain(await props.workingCopy(), t('page.metaStrip.workingCopy'))
  return copyPublished()
}
</script>

<template>
  <div class="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted">
    <UBadge
      v-if="typeLabel"
      :as="editable ? 'button' : 'span'"
      :type="editable ? 'button' : undefined"
      color="neutral"
      variant="subtle"
      size="sm"
      :class="editable ? 'cursor-pointer hover:bg-accented focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary' : undefined"
      :aria-label="editable ? t('page.metaStrip.editType', { type: typeLabel }) : undefined"
      data-testid="page-type-pill"
      @click="editable && emit('editField', 'type')"
    >
      {{ typeLabel }}
    </UBadge>
    <UBadge
      v-if="skill"
      color="primary"
      variant="subtle"
      size="sm"
      icon="i-lucide-bot"
      data-testid="skill-badge"
    >
      {{ t('page.metaStrip.skill') }}
    </UBadge>
    <ViewAgentTextBadge
      v-if="agentText === 'mixed' || agentText === 'all'"
      :label="t('page.agentText.label')"
      :title="t(`page.agentText.${agentText}`)"
    />
    <span v-if="typeLabel && updatedLabel" class="text-dimmed">·</span>
    <span v-if="updatedLabel" :title="updatedTitle">
      <i18n-t keypath="page.metaStrip.lastUpdated" scope="global">
        <template #when>
          <strong class="text-toned">{{ updatedLabel }}</strong>
        </template>
      </i18n-t>
    </span>
    <span v-if="rawHref || workingCopy" class="ml-auto inline-flex items-center gap-1">
      <a
        v-if="rawHref && !workingCopy"
        :href="okfHref"
        class="inline-flex items-center gap-1 rounded border border-default px-1.5 py-1 font-mono text-[12px] text-muted hover:bg-elevated hover:text-highlighted"
        :title="t('page.metaStrip.markdownLink')"
      >
        <UIcon name="i-lucide-file-down" class="size-3.5" />
        {{ t('page.metaStrip.md') }}
      </a>
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded border border-default px-1.5 py-1 font-mono text-[12px] text-muted hover:bg-elevated hover:text-highlighted disabled:opacity-60"
        :disabled="copying"
        :aria-label="copyLabel"
        :title="copyLabel"
        data-testid="copy-as-markdown"
        @click="copyMarkdown"
      >
        <UIcon
          :name="copying ? 'i-lucide-loader-circle' : 'i-lucide-clipboard-copy'"
          :class="['size-3.5', copying && 'animate-spin']"
        />
        {{ t('page.metaStrip.copyButton') }}
      </button>
    </span>
    <!-- Trailing extras (e.g. the edit mode's frontmatter Details toggle). -->
    <slot />
  </div>
</template>
