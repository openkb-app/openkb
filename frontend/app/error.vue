<script setup lang="ts">
import type { NuxtError } from '#app'
import { useI18n } from 'vue-i18n'

/**
 * Full-page error boundary. Replaces Nuxt's default screen — which prints the
 * failing request method, URL and framework message — with the branded state.
 *
 * The 5xx retry re-runs the failed navigation rather than only clearing the
 * error: a transient backend outage is the common case and a plain
 * `clearError()` would re-render the same broken route from cache.
 */
const props = defineProps<{ error: NuxtError }>()

const state = computed(() => errorPageState(props.error))
const status = computed(() => state.value.status)

const { t } = useI18n()
const route = useRoute()
const { isSignedIn } = useCurrentUser()
const deadLink = computed(() => deadMailedLink(route.path, status.value, isSignedIn.value))

/** Re-runs the failed navigation. */
function retry() {
  clearError({ redirect: useRoute().fullPath })
}

// Nuxt renders this boundary in place of `app.vue`, so the `titleTemplate`
// there never runs and the pattern is written out here.
useHead({
  title: () => {
    const code = status.value
    if (deadLink.value === 'invite-closed') return t('error.head.inviteClosed')
    if (deadLink.value) return t('error.head.deadLink')
    if (code === 404) return t('error.head.notFound')
    if (code === 401 || code === 403) return t('error.head.noAccess')
    if (code < 500) return t('error.head.refused')
    return t('error.head.unavailable')
  },
})
</script>

<template>
  <ErrorState :status-code="status" :reason="state.reason" :dead-link="deadLink" full-page @retry="retry" />
</template>
