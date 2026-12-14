<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { ModerationStatus } from '#shared/utils/moderation'

const props = defineProps<{
  status: ModerationStatus | null
  busy: 'publish' | 'revert' | null
  nid?: number
  canEdit: boolean
  canDelete: boolean
  /** 'preparing' while the editor preloads — the Edit button shows the spinner. */
  mode: 'read' | 'preparing' | 'edit'
  /** The editor waits on a collab server that has not answered. */
  collabUnreachable?: boolean
  title: string
  /** The page's revisions page, when this session may follow it. */
  historyHref?: string | null
  /** The page's raw-markdown endpoint (View as Markdown). */
  markdownHref?: string
}>()

const emit = defineEmits<{
  (e: 'revert'): void
  (e: 'edit'): void
  (e: 'retry'): void
  (e: 'cancel'): void
  (e: 'deleted'): void
}>()

const { t } = useI18n()
const { toggleChat } = useSidePane()

// Edit is a client-side handler, so a click before the app has hydrated reaches
// nothing at all and is lost. Offer the control only once it can act. Only the
// hydrating first load is gated; a client-side navigation arrives ready.
const nuxtApp = useNuxtApp()
const ready = ref(import.meta.client && !nuxtApp.isHydrating)
onNuxtReady(() => { ready.value = true })

// Retry takes the place of the focused Edit button; without this, focus falls
// to <body>.
const retryButton = useTemplateRef<{ $el: HTMLElement }>('retryButton')
watch(() => props.collabUnreachable, async (unreachable) => {
  if (!unreachable) return
  await nextTick()
  if (!document.activeElement || document.activeElement === document.body) retryButton.value?.$el.focus()
})
</script>

<template>
  <ViewModerationControls
    :status="status"
    :busy="busy"
    :can-edit="canEdit"
    @revert="emit('revert')"
  />
  <!-- Mounted before the state changes, so screen readers announce it. -->
  <span
    v-if="nid && canEdit"
    role="status"
    :class="collabUnreachable ? 'sr-only sm:not-sr-only self-center text-sm text-toned' : 'sr-only'"
  ><template v-if="collabUnreachable">{{ t('page.readActions.collabUnreachable') }}</template></span>
  <template v-if="nid && canEdit && collabUnreachable">
    <UButton
      ref="retryButton"
      color="warning"
      variant="soft"
      size="sm"
      icon="i-lucide-refresh-cw"
      data-testid="collab-unreachable"
      @click="emit('retry')"
    >
      {{ t('page.readActions.retry') }}
    </UButton>
    <UButton
      color="neutral"
      variant="ghost"
      size="sm"
      @click="emit('cancel')"
    >
      {{ t('common.cancel') }}
    </UButton>
  </template>
  <UButton
    v-else-if="nid && canEdit"
    color="primary"
    variant="solid"
    size="sm"
    icon="i-lucide-pencil"
    :aria-label="t('page.readActions.edit')"
    :disabled="!ready"
    :loading="mode === 'preparing'"
    @click="emit('edit')"
  >
    <!-- Icon-only below `sm`: every character the actions give back is a
         character the breadcrumb trail keeps, and the trail is the only
         orientation on a phone. -->
    <span class="hidden sm:inline">{{ t('page.readActions.edit') }}</span>
  </UButton>
  <!-- No Edit means this session may read but not write here (a plain member of
       the space, say). Say so, rather than leaving the space where the Edit
       button would be silent — an absent button reads as "nothing to do", a
       Read-only chip reads as "this is why". -->
  <UBadge
    v-else-if="nid"
    color="neutral"
    variant="soft"
    size="md"
    icon="i-lucide-eye"
    data-testid="read-only-indicator"
  >
    {{ t('page.readActions.readOnly') }}
  </UBadge>
  <!-- Ask AI sits right of Edit. Yields below md so the breadcrumb trail keeps
       its width: Edit is the only action worth the header on a phone, and the
       floating launcher still opens the same chat at every viewport. -->
  <UButton
    color="neutral"
    variant="outline"
    size="sm"
    icon="i-lucide-sparkles"
    class="hidden md:inline-flex"
    @click="toggleChat()"
  >
    {{ t('page.readActions.askAi') }}
  </UButton>
  <!-- One page-actions menu, the same one edit mode shows. It is offered to
       every reader: Versions and View as Markdown are about the page, not
       about editing it. Move carries the same access signal as Edit, since both
       are node-update acts; delete carries Drupal's own delete grant, which is
       a different permission. -->
  <ViewPageMenu
    v-if="nid"
    :nid="nid"
    :title="title"
    :can-move="canEdit"
    :can-delete="canDelete"
    :history-href="historyHref"
    :markdown-href="markdownHref"
    @deleted="emit('deleted')"
  />
</template>
