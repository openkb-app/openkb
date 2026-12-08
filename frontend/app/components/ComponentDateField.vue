<script setup lang="ts">
import { parseDate } from '@internationalized/date'
import type { DateValue } from '@internationalized/date'
import { ref, useTemplateRef, watch } from 'vue'
import { checkPropValue, isIsoDate } from '#shared/utils/comark-prop-types'
import type { ComarkPropSchema } from '#shared/utils/comark-prop-types'

/**
 * A component's date prop edited in place: Nuxt UI's date field in the
 * reader's locale, the one the read view formats the date in.
 *
 * It stores when the focus leaves the field:
 * - every segment filled and the prop's schema takes the date: that date;
 * - every segment empty: no date;
 * - anything else: nothing, and the field shows the stored date again.
 */
const props = defineProps<{
  value: string | null
  label: string
  schema: ComarkPropSchema
}>()
const emit = defineEmits<{
  change: [value: string | null]
}>()

const readerLocale = typeof navigator === 'undefined' ? undefined : navigator.language
const root = useTemplateRef<HTMLElement>('root')

/** The stored value as a date value, or none. */
function dateValueOf(value: string | null): DateValue | undefined {
  return value && isIsoDate(value) ? parseDate(value) : undefined
}

// The field's own value: a new object for the value it just reported would reset the segment being typed.
const model = ref<DateValue | undefined>(dateValueOf(props.value))
watch(() => props.value, (value) => {
  if (value !== model.value?.toString()) {
    model.value = dateValueOf(value)
  }
})

/** Whether the field's day, month and year segments are all empty, all filled, or neither. */
function segmentsState(): 'empty' | 'filled' | 'partial' {
  const segments = [...root.value?.querySelectorAll('[data-reka-date-field-segment]:not([data-reka-date-field-segment="literal"])') ?? []]
  const empty = segments.filter(segment => segment.hasAttribute('data-placeholder')).length
  if (segments.length > 0 && empty === segments.length) {
    return 'empty'
  }
  return empty === 0 ? 'filled' : 'partial'
}

/** The date to store once the focus leaves: `null` for none, `undefined` to keep the stored one. */
function dateToStore(): string | null | undefined {
  const state = segmentsState()
  if (state === 'empty') {
    return null
  }
  const iso = model.value?.toString().slice(0, 10)
  if (state === 'partial' || !iso || checkPropValue(props.schema, iso) !== null) {
    return undefined
  }
  return iso
}

/** Stores the field's date as the focus leaves it, or shows the stored one again. */
function storeOnLeave(event: FocusEvent) {
  if (root.value?.contains(event.relatedTarget as Node | null)) {
    return
  }
  const next = dateToStore()
  if (next === undefined) {
    model.value = dateValueOf(props.value)
    return
  }
  if (next !== props.value) {
    emit('change', next)
  }
}
</script>

<template>
  <span ref="root" class="contents" @focusout="storeOnLeave">
    <UInputDate
      :model-value="model"
      :aria-label="label"
      :locale="readerLocale"
      variant="none"
      size="xs"
      :ui="{ base: 'p-0 text-xs [color:inherit]', segment: 'p-0 data-[segment=day]:w-auto data-[segment=month]:w-auto data-[segment=year]:w-auto [color:inherit] focus:bg-elevated' }"
      @update:model-value="(date: DateValue | null | undefined) => model = date ?? undefined"
    />
  </span>
</template>
