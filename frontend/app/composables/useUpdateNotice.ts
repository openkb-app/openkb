import type { DropdownMenuItem } from '@nuxt/ui'
import type { ComposerTranslation } from 'vue-i18n'
import { backendUrl } from '#shared/utils/user'

/**
 * The OpenKB update status Drupal answers at
 * `/admin/reports/openkb-update?_format=json`.
 *
 * - `status`: `development`, `unknown`, `current`, `update` or `security`;
 * - `build`, `advisory`, `notes`: the build to update to, the advisories it
 *   fixes and its release notes;
 * - `action`: what the site owner has to do;
 * - `managedBy`: who updates the site for its owner; set, the app shows
 *   nothing.
 */
export interface UpdateNotice {
  status: string
  installed: string | null
  build: string | null
  advisory: string | null
  notes: string | null
  action: string | null
  instructions: string
  managedBy: string | null
}

/** The report the user-menu hint links to. */
export const UPDATE_REPORT_PATH = '/admin/reports/openkb-update'

/** The notice the app shows: none where a host updates the site. */
export function shownNotice(notice: UpdateNotice | null | undefined): UpdateNotice | null {
  return notice && !notice.managedBy ? notice : null
}

/**
 * The user-menu hint while a newer, non-security build exists; a missing
 * security fix has the banner instead.
 */
export function updateHintItem(t: ComposerTranslation, notice: UpdateNotice | null, backendBase: string | undefined): DropdownMenuItem | null {
  if (notice?.status !== 'update') return null
  return {
    label: t('chrome.updateNotice.updateAvailable', { build: notice.build }),
    icon: 'i-lucide-circle-arrow-up',
    to: backendUrl(backendBase, UPDATE_REPORT_PATH),
    external: true,
  }
}

/**
 * The update status, for sessions that may read it; `null` for any other.
 *
 * Read in the browser after the page is drawn: the banner is no reason to
 * hold up the server render, and Drupal answers from what cron stored.
 */
export function useUpdateNotice() {
  const { canViewUpdates } = useCurrentUser()
  const { data } = useAsyncData(
    'okb-update-notice',
    async () => {
      if (!canViewUpdates.value) return null
      try {
        // The forwarding route is JSON-only; a GET has to name it.
        return await $fetch<UpdateNotice>(`/api/drupal${UPDATE_REPORT_PATH}`, {
          query: { _format: 'json' },
          headers: { Accept: 'application/json' },
        })
      }
      catch {
        return null
      }
    },
    { server: false, lazy: true, default: () => null, watch: [canViewUpdates] },
  )
  return computed(() => shownNotice(data.value))
}
