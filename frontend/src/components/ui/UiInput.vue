<script setup lang="ts">
import { useTemplateRef } from 'vue'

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

// Exposed for hosts that drive the element imperatively (focus,
// select, caret placement after a popover has measured).
const inputEl = useTemplateRef<HTMLInputElement>('inputEl')
defineExpose({ inputEl })
</script>

<template>
  <input
    v-if="bare"
    ref="inputEl"
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :required="required"
    class="bg-transparent text-2xs text-foreground outline-none"
    :class="mono ? 'font-mono' : ''"
    @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  />
  <input
    v-else
    ref="inputEl"
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :required="required"
    class="w-full rounded border border-input bg-card outline-none focus:border-ring"
    :class="[
      mono ? 'font-mono' : '',
      compact ? 'py-0.5' : size === 'md' ? 'px-3 py-1.5 text-sm' : 'px-2 py-1 text-xs',
    ]"
    @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  />
</template>
