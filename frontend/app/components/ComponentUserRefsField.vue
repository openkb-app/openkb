<script setup lang="ts">
import { computed } from 'vue'
import { formatUserRefs, parseUserRefs } from '#shared/utils/comark-prop-types'
import type { UserRef } from '#shared/utils/comark-prop-types'
import { useMentionSearch } from '~/composables/useMentionSearch'

/**
 * A component's user list edited in place: the picked users as tags, typing
 * searches the site's users like the @-mention picker, arrows and Enter pick
 * one, Backspace drops the last. The suggestions leave out the picked users,
 * so Enter never drops one.
 */
const props = defineProps<{
  value: string | null
  label: string
}>()
const emit = defineEmits<{
  change: [value: string | null]
}>()

const { mentionQuery, mentionItems } = useMentionSearch()
const selected = computed(() => parseUserRefs(props.value))
const suggestions = computed<UserRef[]>(() => {
  const picked = new Set(selected.value.map(user => user.uid))
  return mentionItems.value
    .filter(item => !picked.has(item.id))
    .map(item => ({ uid: item.id, name: item.label }))
})

/** Stores the picked users; none unsets the prop. */
function storePickedUsers(users: UserRef[]) {
  emit('change', users.length > 0 ? formatUserRefs(users) : null)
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
    :placeholder="selected.length === 0 ? `${label}…` : undefined"
    variant="none"
    size="xs"
    :trailing="false"
    :ui="{ base: 'p-0 min-h-0 text-xs [color:inherit]', tagsItem: 'text-xs', tagsInput: selected.length === 0 ? 'min-w-16' : 'w-1 min-w-0 flex-none focus:min-w-16 focus:flex-1' }"
    @update:model-value="storePickedUsers"
  />
</template>
