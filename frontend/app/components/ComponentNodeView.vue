<script setup lang="ts">
import { NodeViewContent, NodeViewWrapper } from '@tiptap/vue-3'
import type { NodeViewProps } from '@tiptap/vue-3'
import { useElementVisibility } from '@vueuse/core'
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import ComponentDateField from './ComponentDateField.vue'
import ComponentSettingsMenu from './ComponentSettingsMenu.vue'
import ComponentUserRefsField from './ComponentUserRefsField.vue'
import { comarkEditorParts } from '#okb-comark-editor-parts'
import { comarkVueComponents } from '#okb-comark-vue-components'
import { comarkComponentDeclarations, labelOfComarkComponent, listEnumItemsOfComarkProp } from '#shared/utils/comark-components'
import { isDateSchema, isUserRefsSchema } from '#shared/utils/comark-prop-types'
import { focusComponentField, moveCaretIntoComponentBody } from '~/editor/component-fields'

/**
 * The editor's node view of every block component (ADR 0025): the read
 * component inside Tiptap's wrapper, the body in its default slot, a field in
 * each slot named after a prop, picked by the prop's kind and schema, and a
 * settings menu for the other props, mounted while the block is in the
 * viewport.
 */
const props = defineProps<NodeViewProps>()
const declaration = comarkComponentDeclarations[props.node.type.name]!
const component = comarkVueComponents[declaration.tag]
const editorPart = comarkEditorParts[declaration.tag]
const settingsMenu = editorPart?.settingsMenu ?? ComponentSettingsMenu
const componentLabel = labelOfComarkComponent(declaration)
const { t } = useI18n()
const menuProps = Object.fromEntries(Object.entries(declaration.props).filter(([name]) => !declaration.propsEditedInPlace.includes(name)))
const hasSettingsMenu = Object.keys(menuProps).length > 0
// `none` keeps a body nested in this one from showing this hint.
const bodyHintStyle = { '--okb-body-hint': declaration.bodyHint ? JSON.stringify(declaration.bodyHint) : 'none' }

/** The node's props; the same object while they stay, so typing in the body re-renders no control. */
const componentProps = computed<Record<string, unknown>>((previous) => {
  const next = Object.fromEntries(Object.keys(declaration.props).map(name => [name, props.node.attrs[name] ?? undefined]))
  return previous && Object.keys(next).every(name => previous[name] === next[name]) ? previous : next
})

/**
 * Stores a field's value on the node, by the prop's kind.
 * - An empty number field is unset.
 * - A text field keeps one line: a pasted line break becomes a space.
 */
function storeFieldValue(name: string, event: Event) {
  const field = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  const kind = declaration.props[name]!.kind
  if (kind === 'boolean') {
    props.updateAttributes({ [name]: (field as HTMLInputElement).checked })
    return
  }
  if (kind === 'number') {
    props.updateAttributes({ [name]: field.value === '' ? null : Number(field.value) })
    return
  }
  props.updateAttributes({ [name]: field.value.replace(/\s*\n\s*/g, ' ') })
}

/** The control of a prop edited in place. */
function controlOfField(name: string): 'enum' | 'boolean' | 'date' | 'user-refs' | 'text' {
  const prop = declaration.props[name]!
  if (isDateSchema(prop.schema)) {
    return 'date'
  }
  if (isUserRefsSchema(prop.schema)) {
    return 'user-refs'
  }
  if (prop.kind === 'enum' || prop.kind === 'boolean') {
    return prop.kind
  }
  return 'text'
}

/** Each in-place field's accessible name and placeholder, resolved once: the view re-renders as the body is typed in. */
const fieldTexts = computed(() => Object.fromEntries(declaration.propsEditedInPlace.map(name => [name, {
  label: t('comark.field.label', { component: componentLabel, name }),
  placeholder: t('comark.field.placeholder', { component: componentLabel, name }),
}])))

/** The accessible name of a prop's field. */
function labelOfField(name: string): string {
  return fieldTexts.value[name]!.label
}

/**
 * The keys of a field: Enter and Esc go to the body, Tab and Shift+Tab walk
 * the fields, Tab past the last one goes to the body. Enter in an open list
 * picks its entry.
 */
function handleFieldKeydown(name: string, event: KeyboardEvent) {
  const pos = props.getPos()
  if (pos === undefined || event.isComposing || event.keyCode === 229) {
    return
  }
  const listOpen = (event.target as HTMLElement).getAttribute('aria-expanded') === 'true'
  if ((event.key === 'Enter' && !listOpen) || event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    moveCaretIntoComponentBody(props.editor, pos)
    return
  }
  if (event.key !== 'Tab') {
    return
  }
  const fields = declaration.propsEditedInPlace
  const next = fields.indexOf(name) + (event.shiftKey ? -1 : 1)
  if (next < 0) {
    return
  }
  event.preventDefault()
  if (next >= fields.length) {
    moveCaretIntoComponentBody(props.editor, pos)
  }
  else {
    focusComponentField(props.editor.view, pos, fields[next]!)
  }
}

/** The enum's values with their labels. */
function optionsOfEnum(name: string) {
  return listEnumItemsOfComarkProp(declaration.props[name]!)
}

/** The label of an enum field's current value. */
function labelOfEnumValue(name: string): string {
  const value = componentProps.value[name] ?? declaration.props[name]!.default
  return optionsOfEnum(name).find(option => option.value === value)?.label ?? ''
}

/** Whether the caret is in this component; an empty body takes room only then, as the read view has none. */
const caretInside = computed(() => {
  const pos = props.getPos()
  const { from } = props.editor.state.selection
  return pos !== undefined && from > pos && from < pos + props.node.nodeSize
})

const wrapper = useTemplateRef<InstanceType<typeof NodeViewWrapper>>('wrapper')
const inViewport = useElementVisibility(wrapper)
</script>

<template>
  <NodeViewWrapper ref="wrapper" class="okb-component-node-view relative" :class="{ 'okb-caret-inside': caretInside }">
    <component :is="component" v-bind="componentProps">
      <template v-for="name in declaration.propsEditedInPlace" :key="name" #[name]>
        <!-- Each field takes the look of the slot it stands in. -->
        <!-- A composite control takes its keys on the way down to its parts. -->
        <span
          v-if="controlOfField(name) === 'date' || controlOfField(name) === 'user-refs'"
          :data-okb-field="name"
          contenteditable="false"
          class="inline-flex align-top"
          @keydown.capture="handleFieldKeydown(name, $event)"
        >
          <ComponentDateField
            v-if="controlOfField(name) === 'date'"
            :value="(componentProps[name] as string | null) ?? null"
            :label="labelOfField(name)"
            :schema="declaration.props[name]!.schema!"
            @change="(value: string | null) => updateAttributes({ [name]: value })"
          />
          <ComponentUserRefsField
            v-else
            :value="(componentProps[name] as string | null) ?? null"
            :label="labelOfField(name)"
            @change="(value: string | null) => updateAttributes({ [name]: value })"
          />
        </span>
        <!-- The hidden copy of the value's label sizes the field, as the read view's text; the select lies over it. -->
        <span
          v-else-if="controlOfField(name) === 'enum'"
          class="relative inline-block align-top"
        >
          <span class="invisible whitespace-pre" aria-hidden="true">{{ labelOfEnumValue(name) }}</span>
          <select
            :value="componentProps[name] ?? declaration.props[name]!.default"
            :aria-label="labelOfField(name)"
            :data-okb-field="name"
            contenteditable="false"
            class="absolute inset-0 w-full cursor-pointer appearance-none rounded border-0 bg-transparent p-0 [font:inherit] [color:inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            @change="storeFieldValue(name, $event)"
            @keydown="handleFieldKeydown(name, $event)"
          >
            <option v-for="option in optionsOfEnum(name)" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </span>
        <input
          v-else-if="controlOfField(name) === 'boolean'"
          type="checkbox"
          :checked="componentProps[name] === true"
          :aria-label="labelOfField(name)"
          :data-okb-field="name"
          contenteditable="false"
          @change="storeFieldValue(name, $event)"
          @keydown="handleFieldKeydown(name, $event)"
        >
        <!-- The hidden copy of the value sizes the field to its text. -->
        <span
          v-else-if="declaration.props[name]!.kind === 'number'"
          class="inline-grid w-full align-top after:invisible after:whitespace-pre after:content-[attr(data-value)] after:[grid-area:1/1]"
          :data-value="String(componentProps[name] ?? '') || fieldTexts[name]!.placeholder"
        >
          <input
            :value="componentProps[name] ?? ''"
            type="number"
            :placeholder="fieldTexts[name]!.placeholder"
            :aria-label="labelOfField(name)"
            :data-okb-field="name"
            contenteditable="false"
            class="w-full min-w-0 border-0 bg-transparent p-0 [grid-area:1/1] [font:inherit] [letter-spacing:inherit] [text-transform:inherit] [color:inherit] focus:outline-none focus:ring-0"
            @input="storeFieldValue(name, $event)"
            @keydown="handleFieldKeydown(name, $event)"
          >
        </span>
        <!-- The hidden copy of the value sizes the field and wraps its text as the read view does. -->
        <span
          v-else
          class="inline-grid w-full align-top after:invisible after:whitespace-pre-wrap after:break-words after:content-[attr(data-value)] after:[grid-area:1/1]"
          :data-value="`${String(componentProps[name] ?? '') || fieldTexts[name]!.placeholder} `"
        >
          <textarea
            :value="String(componentProps[name] ?? '')"
            rows="1"
            :placeholder="fieldTexts[name]!.placeholder"
            :aria-label="labelOfField(name)"
            :data-okb-field="name"
            contenteditable="false"
            class="block w-full min-w-0 resize-none overflow-hidden border-0 bg-transparent p-0 [grid-area:1/1] break-words [font:inherit] [letter-spacing:inherit] [text-transform:inherit] [color:inherit] focus:outline-none focus:ring-0"
            @input="storeFieldValue(name, $event)"
            @keydown="handleFieldKeydown(name, $event)"
          />
        </span>
      </template>
      <template v-if="declaration.slot" #default>
        <NodeViewContent class="okb-prose-box" data-okb-body :style="bodyHintStyle" />
      </template>
    </component>
    <component
      :is="settingsMenu"
      v-if="hasSettingsMenu && inViewport"
      :declaration="declaration"
      :menu-props="menuProps"
      :values="componentProps"
      @change="(name: string, value: unknown) => updateAttributes({ [name]: value })"
    />
  </NodeViewWrapper>
</template>
