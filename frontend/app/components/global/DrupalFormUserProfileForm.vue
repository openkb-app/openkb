<script setup lang="ts">
/**
 * Drupal's account form in the profile screen's form mode.
 *
 * - After a one-time login (`pass-reset-token`): the new-password step, on a
 *   sign-in card.
 * - Otherwise: the profile screen, in the app's chrome.
 */
defineProps<{
  /** Drupal's own form attributes. */
  attributes?: Record<string, unknown>
  method?: string
}>()

const route = useRoute()
const { title } = useKbCePage()
const resetting = 'pass-reset-token' in route.query
// Posts back with the one-time login's token, which waives the current password.
const action = route.fullPath

useHead({ title })
</script>

<template>
  <ChromeAuthCard v-if="resetting" :title="title" :action="action" :attributes="attributes" :method="method">
    <slot />
  </ChromeAuthCard>
  <DrupalFormDefault v-else :attributes="attributes" :method="method">
    <slot />
  </DrupalFormDefault>
</template>
