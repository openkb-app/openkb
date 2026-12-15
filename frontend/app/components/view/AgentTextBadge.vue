<script setup lang="ts">
// The small warning badge on a page or search hit that holds agent text no person reviewed.
defineProps<{
  label: string
  /** The longer text a hover shows. */
  title?: string
}>()
</script>

<template>
  <UBadge
    color="warning"
    variant="outline"
    size="sm"
    icon="i-lucide-bot"
    :title="title"
    data-testid="agent-text-badge"
  >
    {{ label }}
  </UBadge>
</template>
