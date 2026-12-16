<script setup lang="ts">
/**
 * The session user in the app chrome: avatar, and the account menu behind it.
 * Rendered twice — compact in the navbar, with the account name beside it in
 * the sidebar footer — off one shared `/api/me` fetch and one shared menu.
 *
 * The menu items are Drupal's `account` menu, fetched with the connector's
 * menu support exactly as the Lupus Decoupled starter's account navigation
 * does. Nothing about signing out is reimplemented here: "Log out" goes to the
 * URL Drupal delivers, carrying the CSRF token `user.logout` requires, and
 * following it is an ordinary page load. That request reaches Drupal through
 * the same CE proxy every page uses, so Drupal ends the session, expires its
 * own session cookie through the proxy's passed-through `Set-Cookie`, and
 * answers with a redirect the connector follows. Presentation — the avatar
 * chip, the name, the dropdown — is this app's; every href in it is Drupal's.
 *
 * Two entries are this app's own pages rather than Drupal's menu links:
 * - the help page at `/help/shortcuts`, which the account menu is the visible
 *   way into;
 * - "Edit profile" at `/user/<uid>/edit`, Drupal's account form (name,
 *   password, picture) rendered in this frontend through the CE API.
 *
 * "Language" picks the UI language with `setLocale()`, shown only while the
 * site offers more than one.
 *
 * Two entries address the Drupal backend directly, a full navigation to
 * `public.drupalBaseUrl`: the backend itself, for an admin session only, and
 * "Update available", the OpenKB update status, while a newer build exists.
 *
 * An anonymous session gets the menu's sign-in link instead of the dropdown:
 * there is no identity to show and nothing to sign out of. That is a real
 * state — the auth middleware normally keeps anonymous sessions off these
 * pages, but a session can expire between SSR and this fetch.
 *
 * Before following "Log out", the account's offline copies are deleted, so the
 * next account on this browser cannot read them. With edits the server never
 * acknowledged, or a page whose leave-page prompt would ask, the copies are
 * deleted only once the user confirms, and the browser's leave-page prompt
 * does not ask again. "Log out" is a menu button,
 * so no click opens the logout URL around the clean-up.
 *
 * Opening on hover is `HoverDropdownMenu`'s, not this component's.
 */
import type { DropdownMenuItem } from '@nuxt/ui'
import { ConfigProvider } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import { accountItemIcon, isLogoutItem, signInItem, type AccountMenuItem } from '#shared/utils/account-menu'
import { backendUrl } from '#shared/utils/user'
import { offeredLocaleCodes } from '#shared/utils/site-languages'
import { updateHintItem } from '~/composables/useUpdateNotice'
import { deleteOfflineCopies, offlineCopiesOf } from '~/utils/offline-copies'

withDefaults(defineProps<{
  /** Show the account name next to the avatar (the sidebar footer variant). */
  withName?: boolean
  /** Drop the sign-in label — for the collapsed sidebar rail, which has no
   *  room for it. The avatar and the icon still carry the state. */
  compact?: boolean
}>(), { withName: false, compact: false })

// Reka mints the trigger and content ids through its ConfigProvider's `useId`,
// which Nuxt UI wires to Vue's — and the two renders fork that counter's id
// namespace differently, so they disagree on the trigger's id. A sequence of
// this menu's own reads the same in both, and keeps the content's
// aria-labelledby on the button that opens it. The prefix comes from this
// instance, because the phone chrome mounts a second copy in the slideover and
// two menus sharing an id would leave that labelling ambiguous.
const { t, locale, locales, setLocale } = useI18n()
const menuIdPrefix = useId()
let rekaIds = 0
const nextRekaId = () => `${menuIdPrefix}-${rekaIds++}`

const { user, name, uid, avatar, isSignedIn, isAdmin } = useCurrentUser()
const { accountMenu } = await useAccountMenu()
const updateNotice = useUpdateNotice()

const backendBase = useRuntimeConfig().public.drupalBaseUrl as string | undefined

const accountItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = []
  if (uid.value != null) {
    items.push({
      label: t('chrome.userMenu.editProfile'),
      icon: 'i-lucide-user-pen',
      to: `/user/${uid.value}/edit`,
    })
  }
  const updateHint = updateHintItem(t, updateNotice.value, backendBase)
  if (updateHint) {
    items.push(updateHint)
  }
  if (isAdmin.value) {
    items.push({
      label: t('chrome.userMenu.adminBackend'),
      icon: 'i-lucide-shield',
      to: backendUrl(backendBase, '/admin'),
      external: true,
    })
  }
  return items
})

// The in-app help page. A router link, not a backend one: it is this app's own
// page, and it says what this app's editor and chrome answer to.
const helpItems = computed<DropdownMenuItem[]>(() => [{
  label: t('chrome.userMenu.shortcuts'),
  icon: 'i-lucide-keyboard',
  to: '/help/shortcuts',
}])

// The UI language, when the site offers more than one: the shipped locales
// Drupal enables, in Drupal's order. `setLocale()` keeps the module cookie
// current, so the next server render matches.
const languageItems = computed<DropdownMenuItem[]>(() => {
  const offered = offeredLocaleCodes(locales.value.map(({ code }) => code), user.value)
  if (offered.length < 2) {
    return []
  }
  const offeredLocales = locales.value.filter(({ code }) => offered.includes(code))
  offeredLocales.sort((a, b) => offered.indexOf(a.code) - offered.indexOf(b.code))
  const choices = offeredLocales.map(({ code, language, name }) => {
    return {
      label: name ?? code,
      lang: language ?? code,
      slot: 'language' as const,
      type: 'checkbox' as const,
      checked: locale.value === code,
      onSelect: () => setLocale(code),
    }
  })
  return [{
    label: t('chrome.userMenu.language'),
    icon: 'i-lucide-languages',
    children: choices,
  }]
})

const items = computed<DropdownMenuItem[][]>(() => [
  [{ label: name.value ?? t('chrome.userMenu.account'), type: 'label' as const }],
  [...helpItems.value, ...languageItems.value],
  accountItems.value,
  accountMenu.value.map((item): DropdownMenuItem => isLogoutItem(item)
    ? {
        label: item.title,
        icon: accountItemIcon(item),
        onSelect: () => logOutDeletingOfflineCopies(item.relative),
      }
    : {
        label: item.title,
        icon: accountItemIcon(item),
        // A full page load, not a router navigation: the SSR pass is what carries
        // the session cookie to Drupal, and only a real request re-runs it.
        to: item.relative,
        external: true,
      }),
].filter(group => group.length > 0))

// Shared by both menus: a click during a running logout starts no second one.
const loggingOut = useState('user-menu-logging-out', () => false)

/**
 * Deletes this account's offline copies, then loads the logout URL.
 *
 * - Asks first when unsaved edits would go: copies the server never
 *   acknowledged, or a page whose leave-page prompt would ask. Only a
 *   cancelled confirm keeps the session and the copies.
 * - A copy that cannot be read or deleted does not keep the session. Without a
 *   uid there are no copies (`mirrorKey()`).
 * - The in-flight flag stays set until the page unloads; a back/forward
 *   restore clears it.
 */
async function logOutDeletingOfflineCopies(href: string): Promise<void> {
  if (loggingOut.value) {
    return
  }
  loggingOut.value = true
  try {
    const confirmed = await confirmAndDeleteOfflineCopies()
    if (!confirmed) {
      loggingOut.value = false
      return
    }
  }
  catch (error) {
    loggingOut.value = false
    throw error
  }
  window.addEventListener('pageshow', () => {
    loggingOut.value = false
  }, { once: true })
  window.location.assign(href)
}

/**
 * Asks before unsaved edits are lost, then deletes the account's copies.
 *
 * Returns false when the user cancels. An accepted question is not asked
 * again by the leave-page prompt.
 */
async function confirmAndDeleteOfflineCopies(): Promise<boolean> {
  const account = uid.value
  const copies = account == null ? [] : await offlineCopiesOf(account)
  const unsynced = copies.filter(copy => copy.unsynced).length
  if (unsynced > 0 || hasDirtyBeforeUnloadGuards()) {
    if (!window.confirm(unsavedLogoutQuestion(unsynced))) {
      return false
    }
    skipBeforeUnloadGuards()
  }
  await deleteOfflineCopies(copies)
  return true
}

/** The question asked before a logout loses unsaved edits. */
function unsavedLogoutQuestion(unsyncedPages: number): string {
  if (unsyncedPages === 0) {
    return t('chrome.userMenu.logoutUnsaved')
  }
  return t('chrome.userMenu.logoutUnsynced', unsyncedPages)
}

const signIn = computed<AccountMenuItem | undefined>(() => signInItem(accountMenu.value))

// In the collapsed sidebar rail the menu drops out of the rail's box, so the
// rail holds itself open while it is on screen.
const menuOpen = ref(false)
useRailHold(menuOpen)
</script>

<template>
  <UButton
    v-if="!isSignedIn"
    :to="signIn?.relative ?? '/user/login'"
    external
    data-testid="user-sign-in"
    color="neutral"
    variant="ghost"
    size="sm"
    icon="i-lucide-log-in"
    :aria-label="t('chrome.userMenu.signIn')"
    class="min-h-11 min-w-11 justify-center"
  >
    <span v-if="!compact">{{ signIn?.title ?? t('chrome.userMenu.signIn') }}</span>
  </UButton>

  <!-- Both variants are pointer targets in the phone chrome — the navbar one
       avatar-only — so each keeps a 44px box regardless of how small the
       avatar inside it is, and shows where focus is without relying on the
       hover tint. -->
  <ConfigProvider v-else :use-id="nextRekaId">
    <HoverDropdownMenu
      v-model:open="menuOpen"
      :items="items"
      :content="{ align: 'end', side: 'bottom' }"
    >
      <!-- Each language names itself in its own language. -->
      <template #language-label="{ item }">
        <span :lang="item.lang">{{ item.label }}</span>
      </template>
      <button
        type="button"
        data-testid="user-menu"
        class="flex min-h-11 items-center gap-2 rounded-md px-1 py-0.5 hover:bg-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ui-primary)"
        :class="withName ? 'min-w-0' : 'min-w-11 justify-center'"
      >
        <!-- The avatar and its initials are decorative; the sr-only text names the button. -->
        <UAvatar v-bind="avatar" :alt="''" aria-hidden="true" size="sm" />
        <span class="sr-only">{{ name ? t('chrome.userMenu.accountOf', { name }) : t('chrome.userMenu.account') }}</span>
        <span
          v-if="withName"
          aria-hidden="true"
          class="min-w-0 flex-1 truncate text-left text-[12.5px] font-semibold leading-tight text-highlighted"
        >{{ name }}</span>
      </button>
    </HoverDropdownMenu>
  </ConfigProvider>
</template>
