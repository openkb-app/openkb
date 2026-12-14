<script setup lang="ts">
// Reached when the global auth middleware sees no Drupal session cookie.
// Anonymous users get this; everything else is locked.
import { useI18n } from 'vue-i18n'

definePageMeta({ layout: false, middleware: [] })
const { t } = useI18n()
const route = useRoute()
// Unlocalized link (`locale: false`): the router would re-encode the query.
const loginHref = computed(() => {
  const next = route.query.from ? String(route.query.from) : '/'
  return `/user/login?destination=${encodeURIComponent(next)}`
})
</script>

<template>
  <main class="flex min-h-svh items-center justify-center bg-(--okb-ground) px-6">
    <div class="w-full max-w-md rounded-(--okb-radius) bg-default p-8 shadow-[0_0_0_1px_var(--ui-border)]">
      <ChromeLogo class="mb-5" />
      <h1 class="mb-2 text-[20px] font-bold tracking-tight text-highlighted">
        {{ t('error.accessDenied.title') }}
      </h1>
      <p class="mb-5 text-[13.5px] leading-relaxed text-toned">
        {{ t('error.accessDenied.body') }}
      </p>
      <UButton
        :to="loginHref"
        :locale="false"
        color="primary"
        size="md"
        block
        icon="i-lucide-log-in"
      >
        {{ t('error.accessDenied.signIn') }}
      </UButton>
    </div>
  </main>
</template>
