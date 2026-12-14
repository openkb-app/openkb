<script setup lang="ts">
/**
 * The chat below `lg`, where there is no side pane to hold it: a slideover
 * around the same `ChatPanel` the pane renders.
 */
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const { chatOpen, chatEnlarged, closeChat, wide } = useSidePane()
const { canChat } = useCurrentUser()

// The panel loads with the first open; a reader who may chat fetches it on idle.
onNuxtReady(() => {
  if (canChat.value) void import('~/components/chat/ChatPanel.vue')
})

const open = computed({
  get: () => chatOpen.value && !wide.value,
  set: (value) => { if (!value) closeChat() },
})
</script>

<template>
  <USlideover
    v-model:open="open"
    side="right"
    :title="t('chat.title')"
    :description="t('chat.subtitle')"
    :ui="{ content: chatEnlarged ? 'w-full max-w-none' : 'w-full sm:w-[520px] sm:max-w-[92vw]' }"
  >
    <template #content>
      <ChatPanelOnDemand @close="closeChat()" />
    </template>
  </USlideover>
</template>
