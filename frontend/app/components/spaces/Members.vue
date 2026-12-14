<script setup lang="ts">
/**
 * Roster management for one space, straight against the space.
 *
 * The space carries three ranked user-reference fields — `managers`
 * (manage + write), `members` (write) and `viewers` (read only) —
 * and this form maps them onto one list of people with a role each: a user sits
 * in exactly one of the three, so changing a role moves the reference rather
 * than duplicating it. Every edit reloads the space, applies its one change to
 * that roster and sends the whole roster in one PATCH (`/api/spaces/<slug>`),
 * which is what makes the space the aggregate root; so a change made since the
 * form loaded stays.
 *
 * Controls render only for a session Drupal would let manage the space
 * (`canManage`, from the space list); everyone else sees the same list,
 * read-only. A manager who may invite users (`canInvite` on `/api/me`) also
 * invites people by email (`space-invites`). The invitee joins the roster
 * only by accepting; until then the invite is listed as pending, loaded when
 * the form mounts and after each invite or cancel; none while loading or on
 * failure. Cancelling deletes the invite. A row gone stale (accepted or
 * expired since the form loaded) cancels into a reload of both lists and a
 * note; any other refusal keeps the rows.
 *
 * Each list has its own add row: "Add a person" under the people,
 * "Invite by email" under the pending invitations. The pending heading shows
 * only with pending invites. Narrow containers wrap each form row, so it fits
 * a phone.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { KB_SPACE_ROLES, type KbSpaceDetail, type KbSpaceMember, type KbSpaceRole } from '#shared/utils/kb-spaces'
import { cancelSpaceInvite, inviteToSpaceByEmail, isSpaceInvitePending, loadSpacePendingInvites, type KbPendingInvite } from '~/utils/space-invites'

const props = defineProps<{ space: KbSpaceDetail, canManage?: boolean }>()
const emit = defineEmits<{ updated: [KbSpaceDetail] }>()

const { t } = useI18n()
const { canInvite: sessionMayInvite } = useCurrentUser()
const canInvite = computed(() => props.canManage && sessionMayInvite.value)

interface RosterRow extends KbSpaceMember {
  role: KbSpaceRole
}

/** A roster row as the PATCH sends it; a user just picked has no UUID yet. */
type RosterEntry = Omit<RosterRow, 'id'> & { id?: string }

const roleLabels = computed<Record<KbSpaceRole, string>>(() => ({
  manager: t('spaces.members.role.manager'),
  member: t('spaces.members.role.member'),
  viewer: t('spaces.members.role.viewer'),
}))

const roleItems = computed(() => KB_SPACE_ROLES.map(value => ({ label: roleLabels.value[value], value })))

/**
 * The space's roster as one row per user. Ranks are exclusive; if a user
 * appears on more than one field, the highest wins, so nobody is listed twice.
 */
function rosterRows(space: KbSpaceDetail): RosterRow[] {
  const seen = new Set<string>()
  /** The users not listed yet, as rows of the role. */
  const rank = (users: KbSpaceMember[], role: KbSpaceRole) =>
    users.filter((user) => {
      if (seen.has(user.id)) return false
      seen.add(user.id)
      return true
    }).map(user => ({ ...user, role }))
  return [
    ...rank(space.managers, 'manager'),
    ...rank(space.members, 'member'),
    ...rank(space.viewers, 'viewer'),
  ]
}

const rows = computed(() => rosterRows(props.space))

const saving = ref(false)
const error = ref<string | null>(null)

/**
 * Applies `change` to the roster as it now stands and sends the result as the
 * complete roster; adopts the space the server returns.
 */
async function saveRosterChange(change: (current: RosterEntry[]) => RosterEntry[]) {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    const current = await $fetch<KbSpaceDetail>(`/api/spaces/${props.space.slug}`)
    const next = change(rosterRows(current))
    const updated = await csrfFetch<KbSpaceDetail | null>(`/api/spaces/${props.space.slug}`, {
      method: 'PATCH',
      body: {
        managers: next.filter(row => row.role === 'manager').map(rosterRef),
        members: next.filter(row => row.role === 'member').map(rosterRef),
        viewers: next.filter(row => row.role === 'viewer').map(rosterRef),
      },
    })
    if (updated) {
      emit('updated', updated)
      return
    }
    // The session took itself off the roster: the space is gone for it.
    await refreshNuxtData('okb-spaces')
    await navigateTo('/')
  }
  catch (e: unknown) {
    const status = (e as { statusCode?: number })?.statusCode
    error.value = status === 403
      ? t('spaces.members.errorForbidden')
      : status === 503
        ? t('spaces.members.errorUnavailable')
        : t('spaces.members.errorFailed')
  }
  finally {
    saving.value = false
  }
}

/** How the roster PATCH names a row: its UUID, or the uid of a user just picked. */
function rosterRef(row: RosterEntry): string | number {
  return row.id ?? row.uid
}

/** Moves the member to another roster. */
function setRole(member: KbSpaceMember, role: KbSpaceRole) {
  saveRosterChange(current => current.map(row => (row.id === member.id ? { ...row, role } : row)))
}

/** Takes the member off the space's roster. */
function removeMember(member: KbSpaceMember) {
  saveRosterChange(current => current.filter(row => row.id !== member.id))
}

// --- add form -------------------------------------------------------------

interface UserOption { uid: number, name: string }

const candidates = ref<UserOption[]>([])
const searching = ref(false)
const searchTerm = ref('')
const picked = ref<UserOption | undefined>()
const newRole = ref<KbSpaceRole>('member')

let timer: ReturnType<typeof setTimeout> | null = null
let controller: AbortController | null = null

/** Fills the add-a-person options with the users matching `q` who are not on the roster yet. */
async function searchUsers(q: string) {
  if (controller) controller.abort()
  if (!q) { candidates.value = []; return }
  controller = new AbortController()
  searching.value = true
  try {
    const res = await fetch(`/api/drupal/openkb/users?q=${encodeURIComponent(q)}`, {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) { candidates.value = []; return }
    const data = await res.json() as { users?: UserOption[] }
    // People already on the roster are not addable twice — change their role.
    const onRoster = new Set(rows.value.map(row => row.uid))
    candidates.value = (data.users ?? []).filter(user => !onRoster.has(user.uid))
  }
  catch { /* aborted or network — keep the last options */ }
  finally { searching.value = false }
}

watch(searchTerm, (q) => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => searchUsers(q.trim()), 150)
})

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  if (controller) controller.abort()
})

// --- invite form ----------------------------------------------------------

const pendingInvites = ref<KbPendingInvite[]>([])

/** Lists the pending invites; none on failure. */
async function showPendingInvites() {
  if (!canInvite.value) return
  try {
    pendingInvites.value = await loadSpacePendingInvites(props.space)
  }
  catch {
    pendingInvites.value = []
  }
}

onMounted(showPendingInvites)

const cancelling = ref<string | null>(null)

/** Adopts the space as stored, e.g. with an invitee who accepted; keeps the shown one on failure. */
async function reloadSpace() {
  try {
    emit('updated', await $fetch<KbSpaceDetail>(`/api/spaces/${props.space.slug}`))
  }
  catch { /* keep the roster shown */ }
}

/**
 * Cancels the pending invite, then lists the pending ones again.
 *
 * A refused cancel (403/404) asks Drupal whether the invite is still pending:
 * - gone or accepted: a stale row; both lists reload, with a note;
 * - still pending or unreadable (e.g. a lapsed session): the rows stay, with an error.
 */
async function cancelInvite(pending: KbPendingInvite) {
  if (cancelling.value) return
  cancelling.value = pending.id
  error.value = null
  inviteNotice.value = null
  try {
    await cancelSpaceInvite(pending.id)
    await showPendingInvites()
  }
  catch (e: unknown) {
    const status = (e as { statusCode?: number })?.statusCode
    const refused = status === 403 || status === 404
    if (refused && !(await isSpaceInvitePending(pending.id).catch(() => true))) {
      inviteNotice.value = t('spaces.members.inviteNoLongerPending')
      await reloadSpace()
      await showPendingInvites()
    }
    else {
      error.value = refused
        ? t('spaces.members.cancelInviteForbidden')
        : t('spaces.members.cancelInviteFailed')
    }
  }
  finally {
    cancelling.value = null
  }
}

const inviteEmail = ref('')
const inviteRole = ref<KbSpaceRole>('member')
const inviting = ref(false)
const inviteError = ref<string | null>(null)
const inviteNotice = ref<string | null>(null)

/**
 * The sentence for a refused invite: Drupal's own for a 422, without the
 * property path (`mail.0.value: `) or `Entity is not valid: ` JSON:API puts first.
 */
function inviteErrorMessage(e: unknown): string {
  const err = e as { statusCode?: number, data?: { data?: { violations?: Array<{ detail?: string }> } } }
  const detail = err?.data?.data?.violations?.[0]?.detail
  if (err?.statusCode === 422 && detail) return detail.replace(/^(?:Entity is not valid|[a-z_]+(?:\.\d+(?:\.[a-z_]+)?)?): /, '')
  if (err?.statusCode === 403) return t('spaces.members.inviteForbidden')
  return t('spaces.members.inviteFailed')
}

/** An email whose domain has a name and a top-level part, as Drupal requires. */
const MAIL_PATTERN = /^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$/

/** Invites `inviteEmail` onto the roster and lists the invite as pending. */
async function invite() {
  const email = inviteEmail.value.trim()
  if (!email || inviting.value) return
  inviteError.value = null
  inviteNotice.value = null
  if (!MAIL_PATTERN.test(email)) {
    inviteError.value = t('spaces.members.inviteInvalidEmail')
    return
  }
  inviting.value = true
  try {
    await inviteToSpaceByEmail(props.space, email, inviteRole.value)
    inviteNotice.value = t('spaces.members.inviteSent', { email })
    inviteEmail.value = ''
  }
  catch (e: unknown) {
    inviteError.value = inviteErrorMessage(e)
  }
  finally {
    inviting.value = false
  }
  await showPendingInvites()
}

/** Adds the picked user to the roster with the chosen role, unless already on it. */
async function addPickedUser() {
  const user = picked.value
  if (!user) return
  const role = newRole.value
  /** The roster with the picked user added, unless already on it. */
  const addUnlessListed = (current: RosterEntry[]) =>
    current.some(row => row.uid === user.uid) ? current : [...current, { ...user, role }]
  await saveRosterChange(addUnlessListed)
  picked.value = undefined
  searchTerm.value = ''
  candidates.value = []
}
</script>

<template>
  <section
    data-testid="space-members"
    class="@container/members rounded-[12px] bg-default px-[18px] pb-4 pt-4 shadow-[0_0_0_1px_var(--ui-border)]"
  >
    <header class="mb-3 flex items-center gap-2">
      <UIcon name="i-lucide-users" class="size-[15px] text-muted" />
      <h2 class="text-[14px] font-semibold tracking-tight text-highlighted">
        {{ t('spaces.members.title') }}
      </h2>
      <UBadge color="neutral" variant="soft" size="sm" data-testid="space-members-count">
        {{ rows.length }}
      </UBadge>
      <UIcon v-if="saving" name="i-lucide-loader-circle" class="size-[13px] animate-spin text-muted" />
    </header>

    <UAlert
      v-if="error"
      data-testid="space-members-error"
      color="error"
      variant="soft"
      icon="i-lucide-alert-circle"
      :description="error"
      class="mb-3"
    />

    <ul v-if="rows.length" class="flex flex-col divide-y divide-(--ui-border)">
      <li
        v-for="row in rows"
        :key="row.id"
        :data-testid="`space-member-${row.name}`"
        class="flex items-center gap-3 py-2"
      >
        <UIcon name="i-lucide-user" class="size-[13px] shrink-0 text-muted" />
        <span class="min-w-0 break-words text-[13.5px] font-medium text-highlighted">{{ row.name }}</span>

        <div class="ml-auto flex shrink-0 items-center gap-2">
          <USelect
            v-if="canManage"
            :model-value="row.role"
            :items="roleItems"
            value-key="value"
            size="xs"
            :disabled="saving"
            :aria-label="t('spaces.members.roleFor', { name: row.name })"
            :data-testid="`space-member-role-${row.name}`"
            @update:model-value="value => setRole(row, value as KbSpaceRole)"
          />
          <UBadge v-else color="neutral" variant="subtle" size="sm">
            {{ roleLabels[row.role] }}
          </UBadge>

          <UButton
            v-if="canManage"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="saving"
            :aria-label="t('spaces.members.remove', { name: row.name })"
            :data-testid="`space-member-remove-${row.name}`"
            @click="removeMember(row)"
          />
        </div>
      </li>
    </ul>

    <p v-else class="py-2 text-[13px] italic text-muted">
      {{ t('spaces.members.empty') }}
    </p>

    <form
      v-if="canManage"
      data-testid="space-members-add"
      class="mt-3 flex flex-wrap items-center gap-2 border-t border-(--ui-border) pt-3 @md/members:flex-nowrap"
      @submit.prevent="addPickedUser"
    >
      <div data-testid="space-members-search" class="w-full @md/members:w-auto @md/members:min-w-0 @md/members:flex-1">
        <UInputMenu
          v-model="picked"
          v-model:search-term="searchTerm"
          :items="candidates"
          :loading="searching"
          by="uid"
          label-key="name"
          ignore-filter
          :placeholder="t('spaces.members.addPlaceholder')"
          size="sm"
          icon="i-lucide-user-plus"
          class="w-full"
        >
          <template #empty>
            <span class="text-[12px] text-muted">
              {{ searchTerm ? t('spaces.members.noMatches') : t('spaces.members.typeToSearch') }}
            </span>
          </template>
        </UInputMenu>
      </div>

      <USelect
        v-model="newRole"
        :items="roleItems"
        value-key="value"
        size="sm"
        :aria-label="t('spaces.members.addRole')"
        class="min-w-0 flex-1 @md/members:w-28 @md/members:flex-none"
        data-testid="space-members-add-role"
      />

      <UButton
        type="submit"
        size="sm"
        color="neutral"
        :disabled="!picked || saving"
        class="w-16 justify-center"
        data-testid="space-members-add-submit"
      >
        {{ t('spaces.members.add') }}
      </UButton>
    </form>

    <div
      v-if="pendingInvites.length"
      data-testid="space-members-pending"
      class="mt-3 border-t border-(--ui-border) pt-3"
    >
      <h3 class="text-[12.5px] font-semibold text-muted">
        {{ t('spaces.members.pending') }}
      </h3>
      <ul class="flex flex-col divide-y divide-(--ui-border)">
        <li
          v-for="pending in pendingInvites"
          :key="pending.id"
          :data-testid="`space-invite-pending-${pending.mail ?? pending.id}`"
          class="flex items-center gap-3 py-2"
        >
          <UIcon name="i-lucide-mail" class="size-[13px] shrink-0 text-muted" />
          <span class="min-w-0 break-all text-[13.5px] text-toned">{{ pending.mail ?? t('spaces.members.invitedByOther') }}</span>
          <UBadge color="neutral" variant="subtle" size="sm" class="ml-auto shrink-0">
            {{ roleLabels[pending.role] }}
          </UBadge>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            class="shrink-0"
            :loading="cancelling === pending.id"
            :disabled="!!cancelling"
            :aria-label="t('spaces.members.cancelInvite', { invitee: pending.mail ?? t('spaces.members.invitedByOtherPerson') })"
            :data-testid="`space-invite-cancel-${pending.mail ?? pending.id}`"
            @click="cancelInvite(pending)"
          >
            {{ t('common.cancel') }}
          </UButton>
        </li>
      </ul>
    </div>

    <form
      v-if="canInvite"
      data-testid="space-members-invite"
      class="mt-3 flex flex-col gap-2 border-t border-(--ui-border) pt-3"
      @submit.prevent="invite"
    >
      <div class="flex flex-wrap items-center gap-2 @md/members:flex-nowrap">
        <UInput
          v-model="inviteEmail"
          type="email"
          required
          autocomplete="off"
          :placeholder="t('spaces.members.invitePlaceholder')"
          :aria-label="t('spaces.members.inviteEmail')"
          size="sm"
          icon="i-lucide-mail"
          class="w-full @md/members:w-auto @md/members:min-w-0 @md/members:flex-1"
          data-testid="space-members-invite-email"
        />

        <USelect
          v-model="inviteRole"
          :items="roleItems"
          value-key="value"
          size="sm"
          :aria-label="t('spaces.members.inviteRole')"
          class="min-w-0 flex-1 @md/members:w-28 @md/members:flex-none"
          data-testid="space-members-invite-role"
        />

        <UButton
          type="submit"
          size="sm"
          color="neutral"
          :loading="inviting"
          :disabled="!inviteEmail.trim() || inviting"
          class="w-16 justify-center"
          data-testid="space-members-invite-submit"
        >
          {{ t('spaces.members.invite') }}
        </UButton>
      </div>

      <p
        v-if="inviteNotice"
        role="status"
        class="break-words text-[12.5px] text-muted"
        data-testid="space-members-invite-notice"
      >
        {{ inviteNotice }}
      </p>
      <p
        v-if="inviteError"
        role="alert"
        class="break-words text-[12.5px] text-error"
        data-testid="space-members-invite-error"
      >
        {{ inviteError }}
      </p>
    </form>
  </section>
</template>
