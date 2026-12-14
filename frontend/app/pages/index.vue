<script setup lang="ts">
/**
 * Home: what this knowledge base holds — the spaces with their page counts
 * (`/api/spaces`, shared with the sidebar) and the recently changed pages
 * (`/api/kb/recent`). Nothing on this page is authored here; a KB with no
 * content renders empty states rather than a furnished demo.
 */
import { useI18n } from 'vue-i18n'
import { descriptionText } from '#shared/utils/kb-spaces'

const { t } = useI18n()
const { spaces } = useSpaces()
const { pages: recent } = useKbRecentPages()
const { canCreateSpace } = useCurrentUser()

const crumbs = computed(() => [{ label: t('nav.home'), icon: 'i-lucide-home' }])

const spaceCards = computed(() => spaces.value.map(space => ({
  id: space.id,
  name: space.name,
  slug: space.slug,
  description: descriptionText(space.description ?? ''),
  pages: space.pageCount,
})))
const pageCount = computed(() => spaces.value.reduce((total, space) => total + space.pageCount, 0))
</script>

<template>
  <ChromeAppNavbar :crumbs="crumbs" />

  <ChromePageBody>
    <main
      id="main-content"
      tabindex="-1"
      class="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-4 py-6 focus:outline-none sm:px-7"
    >
      <HeroCard :space-count="spaces.length" :page-count="pageCount" />

      <RecentlyUpdated :pages="recent" />

      <SpaceCards :spaces="spaceCards" :can-create="canCreateSpace" />

      <div
        v-if="!spaces.length"
        class="rounded-[12px] bg-default px-4 py-8 text-center text-[13px] italic text-muted shadow-[0_0_0_1px_var(--ui-border)]"
      >
        {{ t('home.noPages') }}
      </div>
    </main>
  </ChromePageBody>
</template>
