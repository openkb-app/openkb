<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const { hide } = useSidePane()
</script>

<template>
  <UButton
    icon="i-lucide-panel-right-close"
    color="neutral"
    variant="ghost"
    size="sm"
    data-testid="side-pane-hide"
    :aria-label="t('chrome.sidePane.hide')"
    class="shrink-0"
    @click="hide({ focus: true })"
  />
</template>
