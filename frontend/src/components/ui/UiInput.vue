<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { useFormFieldLabel } from './formField'

// Inside a labeled UiFormField row the shell carries the row's control
// id — the label's `for` names this input (outside a row it stays
// unwired; a caller-passed id still wins over the wiring).
const field = useFormFieldLabel()

withDefaults(
  defineProps<{
    /** string | number: form fields may start numeric and edit as text. */
    modelValue: string | number
    type?: string
    placeholder?: string
    required?: boolean
    mono?: boolean
    compact?: boolean
    /** Borderless transparent form for chrome-embedded micro inputs. */
    bare?: boolean
    /** md: modal forms (text-sm); sm: toolbars and dense panels. */
    size?: 'sm' | 'md'
  }>(),
  { type: 'text', mono: false, compact: false, bare: false, size: 'sm' },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

// While an IME composition runs, the DOM value is interim state — the
// pinyin not yet committed to words. Reporting it would push half-words
// into the model (a live filter flickers through every intermediate
// spelling), so input events stay unreported until compositionend
// delivers the committed text. The same guard the native v-model
// directive builds in.
let composing = false

function onInput(event: Event): void {
  if (composing) {
    if ((event as InputEvent).isComposing === false) {
      composing = false
    } else {
      return
    }
  }
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(event: CompositionEvent): void {
  composing = false
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

function onBlur(): void {
  composing = false
}

// Exposed for hosts that drive the element imperatively (focus,
// select, caret placement after a popover has measured).
const inputEl = useTemplateRef<HTMLInputElement>('inputEl')
defineExpose({ inputEl })
</script>

<template>
  <input
    v-if="bare"
    ref="inputEl"
    :id="field?.controlId"
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :required="required"
    class="bg-transparent text-2xs text-foreground outline-none"
    :class="mono ? 'font-mono' : ''"
    @input="onInput"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @blur="onBlur"
  />
  <input
    v-else
    ref="inputEl"
    :id="field?.controlId"
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :required="required"
    class="w-full rounded border border-input bg-card outline-none focus:border-ring"
    :class="[
      mono ? 'font-mono' : '',
      compact ? 'py-0.5' : size === 'md' ? 'px-3 py-1.5 text-sm' : 'px-2 py-1 text-xs',
    ]"
    @input="onInput"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @blur="onBlur"
  />
</template>
