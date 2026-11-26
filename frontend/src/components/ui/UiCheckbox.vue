<script setup lang="ts">
import { Check } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    modelValue: boolean
    disabled?: boolean
  }>(),
  { disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>

<template>
  <label
    class="flex items-center gap-1.5 text-xs text-foreground"
    :class="disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'"
  >
    <!-- The native input stays (sr-only) for the semantics: label
         toggling, keyboard, screen readers. The painted box replaces
         the UA chrome — OS-drawn controls are theme-deaf and outside
         the token system (the UiSelect precedent). -->
    <input
      type="checkbox"
      class="peer sr-only"
      :checked="modelValue"
      :disabled="disabled"
      @change="emit('update:modelValue', ($event.target as HTMLInputElement).checked)"
    />
    <span
      class="grid size-3 shrink-0 place-items-center rounded border peer-focus-visible:ring-1 peer-focus-visible:ring-ring"
      :class="modelValue ? 'border-primary bg-primary' : 'border-border bg-card'"
    >
      <Check v-if="modelValue" class="size-2.5 text-primary-foreground" />
    </span>
    <slot />
  </label>
</template>
