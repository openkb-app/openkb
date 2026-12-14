<script setup lang="ts">
/**
 * Drupal's Trust & Agent skills form: per space, the person's trust level and
 * whether their agents use its skills.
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

<style scoped>
/* The intro: its two paragraphs apart, the guide link styled as a link. */
:deep(.drupal-form p + p) {
  margin-top: 0.75rem;
}
:deep(.drupal-form p a) {
  color: var(--ui-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* Wide screens: equal columns, each select filling its own. */
@media (min-width: 640px) {
  :deep(.drupal-form table) {
    table-layout: fixed;
  }
  :deep(.drupal-form tbody td select) {
    max-width: none;
  }
}

/* Phones: one block per space, its name on top, both choices stacked
   under it at full width, each with its label. */
@media (max-width: 639px) {
  :deep(.drupal-form thead) {
    display: none;
  }
  :deep(.drupal-form tbody tr) {
    display: grid;
    gap: 0.75rem;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--ui-border);
  }
  :deep(.drupal-form tbody tr:last-child) {
    border-bottom: 0;
  }
  :deep(.drupal-form tbody td) {
    padding: 0;
    border-bottom: 0;
  }
  :deep(.drupal-form tbody td label.visually-hidden) {
    position: static !important;
    width: auto;
    height: auto;
    overflow: visible;
    clip: auto;
    white-space: normal;
  }
  :deep(.drupal-form tbody td select) {
    max-width: none;
  }
}
</style>
