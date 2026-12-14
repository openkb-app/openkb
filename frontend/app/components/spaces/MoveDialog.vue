<script setup lang="ts">
/**
 * "Move to space…" — the deliberate placement action (OKB-98, folded into
 * OKB-96).
 *
 * Moving is an action rather than a field edit because a space is context: it is
 * not in the `.md` frontmatter and not in the editor's Details form, so the only
 * way to relocate a page is to say so. The write reaches both the published
 * revision and any forward draft (`POST /api/node/<nid>/space`), so every
 * listing regroups at once and publishing a pending draft cannot move the
 * page back.
 */
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  nid: number
  /** The space the page is in now, if the caller knows it. */
  current?: { id: string, name: string } | null
}>()

const emit = defineEmits<{ moved: [{ id: string, name: string }] }>()

const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()
const target = ref<string | undefined>()
const submitting = ref(false)
const error = ref<string | null>(null)

const { spaces, loading, failed, load } = useSpaceOptions()
const toast = useToast()

watch(open, async (isOpen) => {
  if (!isOpen) return
  target.value = undefined
  error.value = null
  await load()
})

async function move() {
  if (!target.value || submitting.value) return
  submitting.value = true
  error.value = null
  try {
    const result = await csrfFetch<{ space: { id: string, name: string } }>(
      `/api/node/${props.nid}/space`,
      { method: 'POST', body: { space: target.value } },
    )
    open.value = false
    emit('moved', result.space)
    toast.add({
      title: t('spaces.move.moved', { space: result.space.name }),
      icon: 'i-lucide-folder-input',
      color: 'success',
    })
  }
  catch (e: unknown) {
    const status = (e as { statusCode?: number })?.statusCode
    error.value = status === 401
      ? t('spaces.move.errorSession')
      : status === 403
        ? t('spaces.move.errorForbidden')
        : status === 404
          ? t('spaces.move.errorNotFound')
          : status === 503
            ? t('spaces.move.errorUnavailable')
            : t('spaces.move.errorFailed')
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('spaces.move.title')"
    :description="current?.name
      ? t('spaces.move.descriptionCurrent', { space: current.name })
      : t('spaces.move.description')"
  >
    <template #body>
      <form data-testid="move-space-form" class="flex flex-col gap-4" @submit.prevent="move">
        <UFormField
          :label="t('spaces.move.spaceLabel')"
          :help="t('spaces.move.spaceHelp')"
        >
          <SpacePicker
            v-model="target"
            :spaces="spaces"
            :exclude="current?.id ?? null"
            :disabled="loading || submitting"
            :placeholder="t('spaces.move.placeholder')"
          />
        </UFormField>

        <UAlert
          v-if="failed"
          color="warning"
          variant="soft"
          icon="i-lucide-alert-circle"
          :description="t('spaces.move.loadFailed')"
        />
        <UAlert
          v-if="error"
          data-testid="move-space-error"
          color="error"
          variant="soft"
          icon="i-lucide-alert-circle"
          :description="error"
        />
      </form>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" :disabled="submitting" @click="open = false">
          {{ t('common.cancel') }}
        </UButton>
        <UButton
          color="primary"
          icon="i-lucide-folder-input"
          :loading="submitting"
          :disabled="!target || submitting"
          data-testid="move-space-submit"
          @click="move"
        >
          {{ t('spaces.move.submit') }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
