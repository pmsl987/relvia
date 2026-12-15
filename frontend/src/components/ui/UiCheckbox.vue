<script setup lang="ts">
/**
 * Checkbox: the painted check control. The semantics — role,
 * checked state, keyboard toggle — come from Reka UI's Checkbox
 * primitive (a button carrying aria-checked); the painted box
 * replaces the UA chrome, which is theme-deaf and outside the token
 * system. The label text rides inside the control, so clicking it
 * toggles and the content names the control for screen readers.
 */
import { Check } from 'lucide-vue-next'
import { CheckboxIndicator, CheckboxRoot } from 'reka-ui'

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
  <CheckboxRoot
    :model-value="modelValue"
    :disabled="disabled"
    class="group flex cursor-pointer items-center gap-1.5 text-xs text-foreground outline-none disabled:cursor-not-allowed disabled:opacity-50"
    @update:model-value="emit('update:modelValue', $event === true)"
  >
    <!-- the painted box: UA chrome is theme-deaf and outside the
         token system (the UiSelect precedent) -->
    <span
      class="grid size-3 shrink-0 place-items-center rounded border border-border bg-card group-focus-visible:ring-1 group-focus-visible:ring-ring group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary"
    >
      <CheckboxIndicator>
        <Check class="size-2.5 text-primary-foreground" />
      </CheckboxIndicator>
    </span>
    <slot />
  </CheckboxRoot>
</template>
