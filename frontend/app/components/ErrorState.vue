<script setup lang="ts">
import type { DeadMailedLink } from '~/utils/mailed-links'
import { useI18n } from 'vue-i18n'

/**
 * Branded failure state, shared by the full-page error boundary (app/error.vue)
 * and by inline regions that fail on their own (search results, editor load).
 *
 * Copy is derived from the status *class* only, with one exception: a refused
 * request may be handed the reason it was refused, which is written for the
 * reader. Proxy paths, upstream bodies and framework stack text are never
 * surfaced — they name internal infrastructure and give a reader nothing to
 * act on. The numeric status rides along as a `data-status` attribute so E2E
 * can assert the mapping without it being visible chrome.
 */
const props = withDefaults(defineProps<{
  /** Status the app decided on: 404, 403/401, another 4xx, or 5xx. */
  statusCode?: number
  /** Renders the standalone centred card instead of an inline panel. */
  fullPage?: boolean
  /** Hides the retry action where a retry cannot help (e.g. a hard 404). */
  retryable?: boolean
  /** Why a refused request was refused, in the words the route answered. */
  reason?: string
  /** Why the page, a mailed sign-in or invite link, opens no more. */
  deadLink?: DeadMailedLink | null
}>(), {
  statusCode: 500,
  fullPage: false,
  retryable: true,
  reason: '',
  deadLink: null,
})

const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()
const { isSignedIn } = useCurrentUser()

type Kind = DeadMailedLink | 'not-found' | 'forbidden' | 'refused' | 'unavailable'

const kind = computed<Kind>(() => {
  if (props.deadLink) return props.deadLink
  if (props.statusCode === 404) return 'not-found'
  if (props.statusCode === 401 || props.statusCode === 403) return 'forbidden'
  if (props.statusCode >= 400 && props.statusCode < 500) return 'refused'
  return 'unavailable'
})

const copy = computed(() => ({
  'login-refused': {
    icon: 'i-lucide-mail-x',
    title: t('error.state.loginRefused.title'),
    description: t('error.state.loginRefused.description'),
  },
  'invite-gone': {
    icon: 'i-lucide-mail-x',
    title: t('error.state.inviteGone.title'),
    description: t('error.state.inviteGone.description'),
  },
  'invite-closed': {
    icon: 'i-lucide-mail-x',
    title: t('error.state.inviteClosed.title'),
    description: t('error.state.inviteClosed.description'),
  },
  'not-found': {
    icon: 'i-lucide-file-question',
    title: t('error.state.notFound.title'),
    description: t('error.state.notFound.description'),
  },
  'forbidden': {
    icon: 'i-lucide-lock',
    title: t('error.state.forbidden.title'),
    description: isSignedIn.value
      ? t('error.state.forbidden.signedIn')
      : t('error.state.forbidden.anonymous'),
  },
  'refused': {
    icon: 'i-lucide-circle-slash',
    title: t('error.state.refused.title'),
    description: props.reason || t('error.state.refused.description'),
  },
  'unavailable': {
    icon: 'i-lucide-cloud-off',
    title: t('error.state.unavailable.title'),
    description: t('error.state.unavailable.description'),
  },
}[kind.value]))

const route = useRoute()
// Unlocalized link (`locale: false`): the router would re-encode the query.
const loginHref = computed(() => `/user/login?destination=${encodeURIComponent(route.fullPath)}`)
const showRetry = computed(() => props.retryable && kind.value === 'unavailable')
const showSignIn = computed(() => !isSignedIn.value && kind.value === 'forbidden')
const showNewLink = computed(() => kind.value === 'login-refused')
const homeIsPrimary = computed(() => !showRetry.value && !showSignIn.value && !showNewLink.value)
</script>

<template>
  <div
    data-testid="error-state"
    :data-status="statusCode"
    :data-kind="kind"
    :class="fullPage
      ? 'flex min-h-svh items-center justify-center bg-(--okb-ground) px-6'
      : 'flex items-center justify-center px-6 py-12'"
  >
    <div
      class="w-full max-w-md rounded-[14px] bg-default p-8 text-center shadow-[0_0_0_1px_var(--ui-border)]"
    >
      <span class="mx-auto mb-4 inline-flex size-11 items-center justify-center rounded-full bg-elevated">
        <UIcon :name="copy.icon" class="size-5 text-toned" />
      </span>

      <h1 class="mb-2 text-[20px] font-bold tracking-tight text-highlighted">
        {{ copy.title }}
      </h1>
      <p class="mb-6 text-[13.5px] leading-relaxed text-toned">
        {{ copy.description }}
      </p>

      <div class="flex flex-col gap-2">
        <UButton
          v-if="showRetry"
          data-testid="error-retry"
          color="primary"
          size="md"
          block
          icon="i-lucide-refresh-cw"
          @click="emit('retry')"
        >
          {{ t('error.state.retry') }}
        </UButton>
        <UButton
          v-if="showSignIn"
          :to="loginHref"
          :locale="false"
          color="primary"
          size="md"
          block
          icon="i-lucide-log-in"
        >
          {{ t('error.state.signIn') }}
        </UButton>
        <UButton
          v-if="showNewLink"
          to="/user/password"
          color="primary"
          size="md"
          block
          icon="i-lucide-mail"
        >
          {{ t('error.state.newSignInLink') }}
        </UButton>
        <UButton
          to="/"
          :color="homeIsPrimary ? 'primary' : 'neutral'"
          :variant="homeIsPrimary ? 'solid' : 'outline'"
          size="md"
          block
          icon="i-lucide-home"
        >
          {{ t('error.state.home') }}
        </UButton>
        <UButton
          v-if="kind === 'not-found'"
          to="/search"
          color="neutral"
          variant="ghost"
          size="md"
          block
          icon="i-lucide-search"
        >
          {{ t('error.state.searchInstead') }}
        </UButton>
      </div>
    </div>
  </div>
</template>
