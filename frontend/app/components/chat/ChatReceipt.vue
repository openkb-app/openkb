<script setup lang="ts">
// Explicit, not auto-imported: the component is rendered by its own vitest
// suite outside a Nuxt app.
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { receiptParts, type Receipt } from '~/utils/chat-receipt'

const props = defineProps<{
  /** What one turn changed. */
  receipt: Receipt
}>()

const { t } = useI18n()

/** "Changed" or "Nothing changed". */
const title = computed(() => (props.receipt.changed ? t('chat.receipt.changed') : t('chat.receipt.nothingChanged')))

/** What changed, in parts. */
const parts = computed(() => receiptParts(t, props.receipt))
</script>

<template>
  <!-- Neutral in both states: "Nothing changed" is a state, not an error. -->
  <UAlert
    data-test="answer-receipt"
    :data-receipt-state="receipt.changed ? 'changed' : 'unchanged'"
    role="group"
    :aria-label="title"
    color="neutral"
    variant="outline"
    class="mt-2"
    :icon="receipt.changed ? 'i-lucide-file-pen-line' : 'i-lucide-file-minus'"
    :title="title"
    :ui="{ title: 'break-words', description: 'break-words' }"
  >
    <template #description>
      <template v-if="receipt.changed">
        <template v-for="(part, i) in parts" :key="i">
          <template v-if="i > 0">{{ t('chat.receipt.separator') }}</template>
          <ULink
            v-if="part.href"
            :to="part.href"
            class="underline"
          >{{ part.text }}</ULink>
          <template v-else>{{ part.text }}</template>
        </template>
      </template>
      <template v-else>{{ t('chat.receipt.noChange') }}</template>
    </template>
  </UAlert>
</template>
