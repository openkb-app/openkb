<script setup lang="ts">
/**
 * Unsaved edits this browser holds for a document the server no longer has.
 *
 * The server rebuilt the page from Drupal, so its mirror never merges in.
 * Show opens the copy block by block as Markdown, marking the blocks that
 * differ from the page, with Copy for one block or all; Discard deletes it.
 */
import { useI18n } from 'vue-i18n'
import type { KeptBlockChange, KeptCopyBlock } from '~/editor/kept-copy-blocks'

const props = defineProps<{
  /** When the oldest unsaved edit was made (ms). */
  since: number
  /** Reads the copy's blocks. */
  readCopy: () => Promise<KeptCopyBlock[]>
}>()
const emit = defineEmits<{ discard: [] }>()

const open = ref(false)
const blocks = ref<KeptCopyBlock[]>([])
const { copy } = useCopyText()
const { t } = useI18n()

const changeLabels = computed<Record<NonNullable<KeptBlockChange>, string>>(() => ({
  changed: t('editor.keptCopy.changed'),
  missing: t('editor.keptCopy.missing'),
}))

const sinceLabel = computed(() =>
  new Date(props.since).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }))

/** Loads the copy and opens it in the dialog. */
async function showCopy() {
  blocks.value = await props.readCopy()
  open.value = true
}

/** Puts every block of the copy on the clipboard, as Markdown. */
function copyAllBlocks() {
  void copy(blocks.value.map(block => block.markdown).join('\n\n'), t('editor.keptCopy.copyAllLabel'))
}

/** Closes the dialog and deletes the copy, once the user confirms. */
function discardCopy() {
  if (!window.confirm(t('editor.keptCopy.discardConfirm'))) {
    return
  }
  open.value = false
  emit('discard')
}
</script>

<template>
  <UAlert
    data-testid="kept-copy-banner"
    role="status"
    class="mb-4"
    color="warning"
    variant="subtle"
    icon="i-lucide-triangle-alert"
    orientation="horizontal"
    :title="t('editor.keptCopy.bannerTitle', { since: sinceLabel })"
    :description="t('editor.keptCopy.bannerDescription')"
    :actions="[
      { label: t('editor.keptCopy.show'), color: 'warning', size: 'sm', onClick: showCopy },
      { label: t('editor.keptCopy.discard'), color: 'neutral', variant: 'outline', size: 'sm', onClick: discardCopy },
    ]"
  />

  <UModal
    v-model:open="open"
    :title="t('editor.keptCopy.dialogTitle')"
    :description="t('editor.keptCopy.dialogDescription', { since: sinceLabel })"
    :ui="{ content: 'sm:max-w-3xl' }"
  >
    <template #body>
      <ol
        :aria-label="t('editor.keptCopy.listLabel')"
        tabindex="0"
        data-testid="kept-copy-text"
        class="max-h-[60vh] space-y-2 overflow-y-auto rounded-md border border-default bg-elevated p-3 font-mono text-sm"
      >
        <li
          v-for="(block, index) in blocks"
          :key="index"
          data-testid="kept-copy-block"
          :data-change="block.change ?? 'none'"
          class="flex items-start gap-2 border-l-4 pl-2"
          :class="block.change ? 'border-warning bg-warning/10' : 'border-transparent'"
        >
          <div class="min-w-0 flex-1">
            <span
              v-if="block.change"
              class="mb-1 block select-none font-sans text-xs font-semibold text-warning"
            >{{ changeLabels[block.change] }}</span>
            <pre class="whitespace-pre-wrap break-words font-mono">{{ block.markdown }}</pre>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-copy"
            :aria-label="t('editor.keptCopy.copyBlock', { number: index + 1 })"
            @click="copy(block.markdown, t('editor.keptCopy.copyBlockLabel'))"
          />
        </li>
      </ol>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">
          {{ t('editor.keptCopy.close') }}
        </UButton>
        <UButton color="neutral" variant="outline" icon="i-lucide-copy" @click="copyAllBlocks">
          {{ t('editor.keptCopy.copyAll') }}
        </UButton>
        <UButton color="error" icon="i-lucide-trash-2" data-testid="kept-copy-discard-dialog" @click="discardCopy">
          {{ t('editor.keptCopy.discard') }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
