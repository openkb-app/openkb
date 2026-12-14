<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineEmits<{ reload: [] }>()

const { t } = useI18n()
</script>

<template>
  <div
    data-testid="external-change-banner"
    class="mb-4 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 flex items-start gap-3"
  >
    <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-5 shrink-0 text-amber-700" />
    <div class="flex-1">
      <p class="font-medium text-amber-900 dark:text-amber-100">
        {{ t('editor.externalChange.title') }}
      </p>
      <p class="text-sm text-amber-800 dark:text-amber-200 mt-1">
        {{ t('editor.externalChange.description') }}
      </p>
    </div>
    <UButton color="warning" size="sm" @click="$emit('reload')">
      {{ t('editor.externalChange.reload') }}
    </UButton>
  </div>
</template>
