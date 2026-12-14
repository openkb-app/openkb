<script setup lang="ts">
import { computed, useSlots } from 'vue'
import { useI18n } from 'vue-i18n'
import { checkPropValue, comarkPropTypeSchemas, userRefNames } from '#shared/utils/comark-prop-types'
import type { IsoDate, UserNames, UserRefs } from '#shared/utils/comark-prop-types'

interface Props {
  title?: string
  status?: 'proposed' | 'accepted' | 'superseded'
  date?: IsoDate
  owner?: UserRefs
  /** @render */
  userNames?: UserNames
}
const props = withDefaults(defineProps<Props>(), { status: 'proposed' })

defineComarkComponent<Props>({
  label: 'Decision',
  icon: 'i-lucide-gavel',
  description: 'A decision with its status, date and owners',
  bodyHint: 'Rationale, optional…',
  shortcut: '<>',
  props: {
    status: { example: 'accepted' },
    date: { insertValue: 'today' },
    owner: { insertValue: 'current-user' },
  },
})
const slots = useSlots()
const { t } = useI18n()

const STATUS_BADGES = {
  proposed: { label: 'comark.decision.status.proposed', color: 'neutral' },
  accepted: { label: 'comark.decision.status.accepted', color: 'success' },
  superseded: { label: 'comark.decision.status.superseded', color: 'warning' },
} as const

/** The status badge, its label translated; an unknown status shows as proposed. */
const badge = computed(() => {
  const { label, color } = STATUS_BADGES[props.status] ?? STATUS_BADGES.proposed
  return { label: t(label), color }
})
/** The date when its schema takes it, else none. */
const validDate = computed(() => props.date && checkPropValue(comarkPropTypeSchemas.IsoDate!, props.date) === null ? props.date : null)
/** The owners' names, as the server looked them up for this reader. */
const ownerNames = computed(() => userRefNames(props.owner, props.userNames).join(', '))
/** Whether the head shows a date: a valid one, or the editor's date field. */
const showsDate = computed(() => Boolean(validDate.value || slots.date))
/** Whether the head shows owners: stored ones, or the editor's owner field. */
const showsOwner = computed(() => Boolean(ownerNames.value || slots.owner))
</script>

<template>
  <!-- - One head line: status, title, date and owner; the optional rationale (body) below it.
       - A title narrower than its 12rem basis pushes date and owner onto a line of their own, the same in editor and read view.
       - The meta line is as tall as the editor's date and owner fields, so a wrapped one takes the same room in both.
       - The editor fills the `title`, `status`, `date` and `owner` slots with its fields, where the read view shows the values (ADR 0022). -->
  <section
    data-test="decision"
    class="my-3 rounded-md border border-default px-3 py-1.5"
  >
    <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
      <UBadge :color="badge.color" variant="subtle" size="sm" class="shrink-0" data-test="decision-status">
        <slot name="status">{{ badge.label }}</slot>
      </UBadge>
      <!-- See Infobox.vue: chrome inside a prose body states its scale as important. -->
      <h3
        v-if="title || slots.title"
        class="okb-box-title min-w-0 grow basis-48 text-sm! font-semibold! text-highlighted! my-0!"
      >
        <slot name="title">{{ title }}</slot>
      </h3>
      <span v-if="showsDate || showsOwner" class="flex min-h-5 shrink-0 items-center text-xs text-muted" data-test="decision-meta">
        <span v-if="showsDate" data-test="decision-date">
          <slot name="date"><NuxtTime
            v-if="validDate"
            :datetime="`${validDate}T00:00:00Z`"
            date-style="medium"
            time-zone="UTC"
          /></slot>
        </span>
        <span v-if="showsDate && showsOwner" class="whitespace-pre" aria-hidden="true"> · </span>
        <span v-if="showsOwner" data-test="decision-owner"><slot name="owner">{{ ownerNames }}</slot></span>
      </span>
    </div>
    <div class="okb-box-body okb-prose-box mt-1 empty:hidden" data-test="decision-body">
      <slot />
    </div>
  </section>
</template>
