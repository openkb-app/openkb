<script setup lang="ts">
import { en } from '@nuxt/ui/locale'

/**
 * Every tab reads "<Page> · OpenKnowledgebase", so a page is identifiable in a
 * tab list and in a screen reader's window switcher; a page that names nothing
 * of its own falls back to the product name alone.
 */
useHead({
  titleTemplate: title => (title ? `${title} · OpenKnowledgebase` : 'OpenKnowledgebase'),
})

/** Nuxt UI's own texts per UI language; a locale without one gets English. */
const NUXT_UI_LOCALES: Record<string, typeof en> = { en }

const { locale } = useI18n()
const nuxtUiLocale = computed(() => NUXT_UI_LOCALES[locale.value] ?? en)

// `lang` is what assistive technology picks the speech synthesizer from.
const localeHead = useLocaleHead({ lang: true, dir: true, seo: false })
useHead(() => ({ htmlAttrs: localeHead.value.htmlAttrs }))
</script>

<template>
  <UApp :locale="nuxtUiLocale">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>
