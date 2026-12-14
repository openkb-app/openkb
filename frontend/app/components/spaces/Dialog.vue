<script setup lang="ts">
/**
 * One form for creating a space and for editing an existing one's settings.
 * Editing leaves the name out — a space's name is its URL, and renaming is the
 * Drupal admin form — and links to the space's Members screen.
 */
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { KbSpaceDetail, KbSpaceReadAccess, KbSpaceTrust } from '#shared/utils/kb-spaces'
import { readAccessChoices, moderationPolicyFlag, agentReviewPolicyFlag, trustChoices } from '~/utils/space-policy'

/** The space being edited; absent is the create mode. */
const props = defineProps<{ space?: KbSpaceDetail | null }>()
const emit = defineEmits<{ updated: [KbSpaceDetail] }>()

const open = defineModel<boolean>('open', { default: false })

const editing = computed(() => !!props.space)
// The footer's Save sits outside the form; it submits by id.
const formId = useId()
// Each mode keeps its own test-id namespace, so a surface asserting on one
// never matches the other — nor the overview's own description behind it.
const idFor = (name: string) => `${editing.value ? 'space-settings' : 'new-space'}-${name}`

const { t } = useI18n()
const toast = useToast()
const { uid, canSetSpaceTrust } = useCurrentUser()

const nameInput = useTemplateRef<{ inputRef?: HTMLInputElement | null }>('nameInput')
const name = ref('')
const description = ref('')
const readAccess = ref<KbSpaceReadAccess>('members_only')
const moderation = ref(true)
const agentReview = ref(true)
const trust = ref<KbSpaceTrust>('normal')
const submitting = ref(false)
const error = ref<string | null>(null)
const nameError = ref<string | null>(null)
/** What the dialog opened on: an edit writes only the fields that moved off it. */
const opened = ref({ description: '', readAccess: 'members_only' as KbSpaceReadAccess, moderation: true, agentReview: true, trust: 'normal' as KbSpaceTrust })

const readAccessOptions = computed(() => readAccessChoices(t).map(option => ({ ...option, testid: idFor(`read-access-${option.value}`) })))
const moderationHint = computed(() => moderationPolicyFlag(t).hint[moderation.value ? 'on' : 'off'])
const agentReviewHint = computed(() => agentReviewPolicyFlag(t).hint[agentReview.value ? 'on' : 'off'])
const trustOptions = computed(() => trustChoices(t))
const trustHint = computed(() => canSetSpaceTrust.value ? t('session.spacePolicy.trustHint') : t('session.spacePolicy.trustHintReadOnly'))

const canSubmit = computed(() => (editing.value || !!name.value.trim()) && !submitting.value)

watch(open, (isOpen) => {
  if (!isOpen) return
  // Editing opens on the space as it stands; creating on Drupal's own
  // defaults: members-only, moderated, agent edits signed off.
  name.value = ''
  description.value = props.space?.description ?? ''
  readAccess.value = props.space?.readAccess ?? 'members_only'
  moderation.value = props.space?.moderation ?? true
  agentReview.value = props.space?.agentReview ?? true
  trust.value = props.space?.trust ?? 'normal'
  error.value = null
  nameError.value = null
  opened.value = {
    description: description.value.trim(),
    readAccess: readAccess.value,
    moderation: moderation.value,
    agentReview: agentReview.value,
    trust: trust.value,
  }
})

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = null
  nameError.value = null
  try {
    if (props.space) await save(props.space)
    else await create()
  }
  catch (e: unknown) {
    describeFailure(e)
    // The refusal is about the name: read it out and let the author retype.
    if (nameError.value) await nextTick(() => nameInput.value?.inputRef?.focus())
  }
  finally {
    submitting.value = false
  }
}

async function create() {
  const space = await csrfFetch<{ id: string, slug: string }>('/api/spaces', {
    method: 'POST',
    body: {
      name: name.value.trim(),
      description: description.value.trim() || undefined,
      readAccess: readAccess.value,
      moderation: moderation.value,
      agentReview: agentReview.value,
    },
  })
  // The space exists from here on: close on that, not on the navigation that
  // follows, so the modal is not still up over the new space's page.
  open.value = false
  // The sidebar and the home page hold their `/api/spaces` payload from
  // before this space existed — re-fetch so it appears without a reload.
  await settle(t('spaces.dialog.createdOpenFailed'), async () => {
    await navigateTo(`/${space.slug}`)
    await refreshNuxtData()
  })
}

async function save(space: KbSpaceDetail) {
  // Only what the author changed: a whole write would put the fields they left
  // alone back over another manager's edit.
  const body: Record<string, unknown> = {}
  if (description.value.trim() !== opened.value.description) body.description = description.value.trim()
  if (readAccess.value !== opened.value.readAccess) body.readAccess = readAccess.value
  if (moderation.value !== opened.value.moderation) body.moderation = moderation.value
  if (agentReview.value !== opened.value.agentReview) body.agentReview = agentReview.value
  if (trust.value !== opened.value.trust) body.trust = trust.value
  if (Object.keys(body).length === 0) {
    open.value = false
    return
  }

  const updated = await csrfFetch<KbSpaceDetail>(`/api/spaces/${space.slug}`, { method: 'PATCH', body })
  open.value = false
  emit('updated', updated)
  // The description rides the space's own CE payload and the space cards.
  await settle(t('spaces.dialog.savedRefreshFailed'), () => refreshNuxtData())
}

/**
 * Runs what follows the write, which the dialog is already closed for: an
 * alert behind a closed modal is never seen, so a failure here goes to a
 * toast, and it says the write itself held.
 */
async function settle(failed: string, run: () => Promise<unknown>) {
  try {
    await run()
  }
  catch {
    toast.add({ title: failed, icon: 'i-lucide-alert-circle', color: 'error' })
  }
}

/**
 * Turns a rejection into what the author can act on. A 422 carries Drupal's own
 * per-field violations; one pointing at `label` renders under the name input,
 * with Drupal's field prefix dropped because the input is already labelled.
 */
function describeFailure(e: unknown) {
  type Violation = { detail?: string, source?: { pointer?: string } }
  const err = e as {
    statusCode?: number
    data?: { data?: { violations?: Violation[] }, violations?: Violation[] }
  }
  const status = err.statusCode
  const violations = err.data?.data?.violations ?? err.data?.violations ?? []
  if (status === 422 && violations.length) {
    const onName = violations.find(v => /\/label$/.test(v.source?.pointer ?? ''))
    if (onName) {
      nameError.value = onName.detail?.replace(/^label:\s*/, '') ?? t('spaces.dialog.nameInvalid')
      return
    }
    error.value = violations.map(v => v.detail).filter(Boolean).join(' ')
    return
  }
  error.value = status === 401
    ? t('spaces.dialog.errorSession')
    : status === 403
      ? (editing.value ? t('spaces.dialog.errorForbiddenManage') : t('spaces.dialog.errorForbiddenCreate'))
      : status === 503
        ? (editing.value ? t('spaces.dialog.errorUnavailableSave') : t('spaces.dialog.errorUnavailableCreate'))
        : editing.value
          ? t('spaces.dialog.errorSaveFailed')
          : t('spaces.dialog.errorCreateFailed')
}
</script>

<template>
  <UModal
    v-model:open="open"
    :ui="{ content: 'sm:max-w-4xl' }"
    :title="editing ? t('spaces.dialog.settingsTitle') : t('spaces.dialog.createTitle')"
    :description="editing
      ? t('spaces.dialog.settingsDescription')
      : t('spaces.dialog.createDescription')"
  >
    <template #body>
      <div class="flex flex-col gap-5">
        <form :id="formId" :data-testid="idFor('form')" class="flex flex-col gap-5" @submit.prevent="submit">
          <UFormField v-if="!editing" :label="t('spaces.dialog.name')" :error="nameError ?? undefined" required>
            <UInput
              ref="nameInput"
              v-model="name"
              autofocus
              :placeholder="t('spaces.dialog.namePlaceholder')"
              size="md"
              class="w-full"
              data-testid="new-space-name"
            />
            <template #error="{ error: message }">
              <span role="alert" data-testid="new-space-name-error">{{ message }}</span>
            </template>
          </UFormField>

          <UFormField :label="t('spaces.dialog.description')" :help="t('spaces.dialog.descriptionHelp')">
            <UTextarea
              v-model="description"
              :rows="2"
              size="md"
              class="w-full"
              :ui="{ base: 'text-sm' }"
              :data-testid="idFor('description')"
            />
          </UFormField>

          <UFormField :label="t('spaces.dialog.readAccess')">
            <SpacePolicyOptions
              v-model="readAccess"
              :options="readAccessOptions"
              :disabled="submitting"
              :aria-label="t('spaces.dialog.readAccess')"
            />
          </UFormField>

          <!-- Two yes/no flags: each switch names its on-state, the hint
               says what the current state does. A fieldset, not a form field:
               each switch is labelled by its own label, the legend names the
               group. -->
          <fieldset class="flex min-w-0 flex-col gap-3">
            <legend class="mb-1 block text-sm font-medium text-default">
              {{ t('spaces.dialog.publishing') }}
            </legend>
            <USwitch
              :id="idFor('moderation')"
              v-model="moderation"
              :label="moderationPolicyFlag(t).label"
              :description="moderationHint"
              :disabled="submitting"
              :data-testid="idFor('moderation')"
            />
            <USwitch
              :id="idFor('agent-review')"
              v-model="agentReview"
              :label="agentReviewPolicyFlag(t).label"
              :description="agentReviewHint"
              :disabled="submitting"
              :data-testid="idFor('agent-review')"
            />
          </fieldset>

          <!-- A site manager sets it; a space manager sees it, read-only. -->
          <UFormField v-if="editing" :label="t('session.spacePolicy.trust')" :help="trustHint">
            <USelect
              v-model="trust"
              :items="trustOptions"
              :disabled="submitting || !canSetSpaceTrust"
              :aria-label="t('session.spacePolicy.trust')"
              class="w-48"
              :data-testid="idFor('trust')"
            />
          </UFormField>
        </form>

        <i18n-t v-if="space" keypath="spaces.dialog.manageMembers" scope="global" tag="p" class="text-sm text-muted">
          <template #link>
            <ULink :to="`/${space.slug}/-/members`" class="underline" data-testid="space-settings-members" @click="open = false">{{ t('spaces.dialog.manageMembersLink') }}<span aria-hidden="true"> →</span></ULink>
          </template>
        </i18n-t>

        <i18n-t v-if="space && uid" keypath="spaces.dialog.skillTrust" scope="global" tag="p" class="text-sm text-muted">
          <template #link>
            <ULink :to="`/user/${uid}/skills`" class="underline" data-testid="space-settings-trust-skills">{{ t('spaces.dialog.skillTrustLink') }}</ULink>
          </template>
        </i18n-t>

        <UAlert
          v-if="error"
          :data-testid="idFor('error')"
          color="error"
          variant="soft"
          icon="i-lucide-alert-circle"
          :description="error"
        />
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="open = false">
          {{ t('common.cancel') }}
        </UButton>
        <UButton
          color="primary"
          :icon="editing ? 'i-lucide-check' : 'i-lucide-plus'"
          :loading="submitting"
          :disabled="!canSubmit"
          :data-testid="idFor('submit')"
          type="submit"
          :form="formId"
        >
          {{ editing ? t('spaces.dialog.save') : t('spaces.dialog.create') }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
