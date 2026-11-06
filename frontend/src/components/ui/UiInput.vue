<script setup lang="ts">
withDefaults(
  defineProps<{
    /** string | number: form fields may start numeric and edit as text. */
    modelValue: string | number
    type?: string
    placeholder?: string
    required?: boolean
    mono?: boolean
    compact?: boolean
  }>(),
  { type: 'text', mono: false, compact: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
</script>

<template>
  <input
    :type="type"
    :value="modelValue"
    :placeholder="placeholder"
    :required="required"
    class="w-full rounded border border-input bg-card px-2 py-1 text-xs outline-none focus:border-ring"
    :class="[mono ? 'font-mono' : '', compact ? 'py-0.5' : '']"
    @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  />
</template>
