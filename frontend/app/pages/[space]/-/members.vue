<script setup lang="ts">
/**
 * `/<space>/-/members` — the roster of one space: people and roles, adding
 * people, inviting by email, pending invitations.
 *
 * - Only for a session that manages the space (`canManage`); everyone else
 *   gets a 403, and the space page offers them no link here.
 * - No generated page alias can collide with the path: pathauto strips a
 *   segment that is only `-`. A hand-set alias still can.
 * - The roster saves per change, as `SpaceMembers` does wherever it sits.
 */
import { useI18n } from 'vue-i18n'
import type { KbSpaceDetail } from '#shared/utils/kb-spaces'

// The sidebar reads the route's space by this name (`spaceSlugOf`).
definePageMeta({ name: 'space-members' })

const { t } = useI18n()
const route = useRoute()
const slug = computed(() => String(route.params.space ?? ''))

// The space list says whether the session manages the space: read it first.
await useSpacesListed()
const { data: space, error: spaceError } = await useSpaceDetail(slug)

if (spaceError.value || !space.value) {
  throw createError({ statusCode: 404, statusMessage: 'Space not found', fatal: true })
}

const { spaces } = useSpaces()
const canManage = computed(() => spaces.value.find(listed => listed.slug === slug.value)?.canManage === true)

if (!canManage.value) {
  throw createError({ statusCode: 403, statusMessage: 'Forbidden', fatal: true })
}

const name = computed(() => space.value?.name ?? slug.value)
const crumbs = computed(() => [
  { label: t('kb.breadcrumbs.spaces'), to: '/', icon: 'i-lucide-folders' },
  { label: name.value, to: `/${slug.value}`, icon: 'i-lucide-folder' },
  { label: t('view.spaceMembers.crumb') },
])

useHead({ title: () => t('view.spaceMembers.title', { space: name.value }) })

/**
 * Shows a saved roster; re-reads the space list, as a roster write can change
 * whether the session manages the space.
 */
function onUpdated(value: KbSpaceDetail) {
  space.value = value
  void refreshNuxtData('okb-spaces')
}
</script>

<template>
  <ChromeAppNavbar :crumbs="crumbs" />

  <ChromePageBody>
    <main
      id="main-content"
      tabindex="-1"
      class="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-4 py-6 focus:outline-none sm:px-7"
    >
      <header class="flex flex-wrap items-center gap-2">
        <UIcon name="i-lucide-users" class="size-5 text-muted" />
        <h1 class="text-[20px] font-semibold tracking-tight text-highlighted" data-testid="space-members-page-title">
          {{ t('view.spaceMembers.title', { space: name }) }}
        </h1>
      </header>

      <SpaceMembers v-if="space" :space="space" :can-manage="canManage" @updated="onUpdated" />
    </main>
  </ChromePageBody>
</template>
