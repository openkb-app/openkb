<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatUserRefs, parseUserRefs, UNKNOWN_USER_NAME } from '#shared/utils/comark-prop-types'
import { accountName, accountUnknown, requestAccountName } from '~/composables/useAccountNames'
import { useMentionSearch } from '~/composables/useMentionSearch'

/** A user as the field lists them. */
interface PickedUser {
  uid: number
  name: string
}

/**
 * A component's user list edited in place: the picked users as tags, typing
 * searches the site's users like the @-mention picker, arrows and Enter pick
 * one, Backspace drops the last. The suggestions leave out the picked users,
 * so Enter never drops one.
 *
 * The value stores uids; a tag shows the account's current name once the
 * lookup answers, the uid until then, the unknown-user text for an account
 * the editor cannot see.
 */
const props = defineProps<{
  value: string | null
  label: string
}>()
const emit = defineEmits<{
  change: [value: string | null]
}>()

const { t } = useI18n()
const placeholder = computed(() => t('comark.field.userRefsPlaceholder', { label: props.label }))
const { mentionQuery, mentionItems } = useMentionSearch()
const selected = computed<PickedUser[]>(() => parseUserRefs(props.value).map(uid => ({ uid, name: nameOf(uid) })))
const suggestions = computed<PickedUser[]>(() => {
  const picked = new Set(selected.value.map(user => user.uid))
  return mentionItems.value
    .filter(item => !picked.has(item.id))
    .map(item => ({ uid: item.id, name: item.label }))
})

/** The account's name as the tag shows it. */
function nameOf(uid: number): string {
  requestAccountName(uid)
  const name = accountName(uid)
  if (name !== undefined) {
    return name
  }
  if (accountUnknown(uid)) {
    return UNKNOWN_USER_NAME
  }
  return String(uid)
}

/** Stores the picked users; none unsets the prop. */
function storePickedUsers(users: PickedUser[]) {
  emit('change', users.length > 0 ? formatUserRefs(users.map(user => user.uid)) : null)
  mentionQuery.value = ''
}
</script>

<template>
  <!-- With users picked, the search input takes room only while focused, so the field is as wide as the read view's names. -->
  <UInputMenu
    v-model:search-term="mentionQuery"
    :model-value="selected"
    :items="suggestions"
    multiple
    ignore-filter
    by="uid"
    label-key="name"
    :aria-label="label"
    :placeholder="selected.length === 0 ? placeholder : undefined"
    variant="none"
    size="xs"
    :trailing="false"
    :ui="{ base: 'p-0 min-h-0 text-xs [color:inherit]', tagsItem: 'text-xs', tagsInput: selected.length === 0 ? 'min-w-16' : 'w-1 min-w-0 flex-none focus:min-w-16 focus:flex-1' }"
    @update:model-value="storePickedUsers"
  />
</template>
