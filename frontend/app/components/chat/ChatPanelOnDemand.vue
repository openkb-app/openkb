<script setup lang="ts">
/**
 * The chat panel, loaded on first use. A failed load says so, with a reload to
 * fetch the chat again and a way to close it.
 */
import { useI18n } from 'vue-i18n'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

const failedActions = computed(() => [
  { label: t('chat.load.reload'), onClick: () => reloadNuxtApp({ force: true }) },
  { label: t('chat.load.close'), color: 'neutral' as const, variant: 'outline' as const, onClick: () => emit('close') },
])
</script>

<template>
  <NuxtErrorBoundary>
    <LazyChatPanel @close="emit('close')">
      <template v-if="$slots.controls" #controls>
        <slot name="controls" />
      </template>
    </LazyChatPanel>
    <template #error>
      <div class="p-4">
        <UAlert
          color="error"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="t('chat.load.failedTitle')"
          :description="t('chat.load.failedDescription')"
          :actions="failedActions"
        />
      </div>
    </template>
  </NuxtErrorBoundary>
</template>
