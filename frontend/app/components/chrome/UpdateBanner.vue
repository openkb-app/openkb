<script setup lang="ts">
/**
 * The banner a site manager sees on every page while a security fix is
 * missing. It cannot be closed: it goes when the site runs the fixed images.
 */
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const notice = useUpdateNotice()

const title = computed(() => {
  const params = {
    build: notice.value?.build ?? '',
    advisory: notice.value?.advisory ?? '',
    action: notice.value?.action ?? '',
  }
  const key = params.advisory ? 'chrome.updateNotice.securityWithAdvisory' : 'chrome.updateNotice.security'
  return t(key, params)
})

const actions = computed(() => [
  ...(notice.value?.notes
    ? [{ label: t('chrome.updateNotice.releaseNotes'), to: notice.value.notes, target: '_blank', color: 'neutral' as const, variant: 'outline' as const }]
    : []),
  { label: t('chrome.updateNotice.howToUpdate'), to: notice.value?.instructions, target: '_blank', color: 'neutral' as const, variant: 'outline' as const },
])
</script>

<template>
  <UBanner
    v-if="notice?.status === 'security'"
    id="okb-security-update"
    data-testid="security-update-banner"
    role="alert"
    color="error"
    icon="i-lucide-shield-alert"
    :title="title"
    :actions="actions"
    :close="false"
  />
</template>
