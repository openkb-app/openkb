<script setup lang="ts">
/**
 * Drupal's Agent skill trust form: per space, whether the person's agents use
 * its skills.
 *
 * A changed choice saves right away; the Save button does the same without
 * JavaScript.
 */
import { saveFormOfChangedChoice } from '~/utils/skill-trust'

defineProps<{
  /** The form's heading, as Drupal-rendered HTML. */
  title?: string
  /** Drupal's own form attributes. */
  attributes?: Record<string, unknown>
  method?: string
}>()

/**
 * Saves the form when a choice changed.
 */
function saveChangedChoice(event: Event): void {
  saveFormOfChangedChoice(event.target)
}
</script>

<template>
  <DrupalFormDefault :title="title" :attributes="attributes" :method="method" @change="saveChangedChoice">
    <slot />
  </DrupalFormDefault>
</template>
