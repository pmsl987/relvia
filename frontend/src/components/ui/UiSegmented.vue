<script setup lang="ts">
/**
 * Segmented control: mutually exclusive options, every option visible
 * at once with its muted hint (a count or a badge) — nothing hides in
 * a dropdown. One row comfortably holds about three options; `wrap`
 * lets a longer set flow to further rows instead of shrinking (the
 * many-short-labels form). Selection, the roving keyboard (arrows
 * move and select, the native-radio grammar) and the radiogroup
 * semantics come from Reka UI's Radio Group; the painted segments
 * keep the token system. Open-ended or free-form option sets belong
 * to UiSelect.
 */
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui'
import { useFormFieldLabel } from './formField'

// Inside a labeled UiFormField row the group is named by the row's
// label (`aria-labelledby` — a radiogroup div is not labelable, `for`
// cannot reach it; the radio items stay self-named by their labels).
const field = useFormFieldLabel()

export interface SegmentedOption {
  value: string
  label: string
  /** A muted suffix inside the segment: a count or a badge. */
  hint?: string
  disabled?: boolean
}

withDefaults(
  defineProps<{
    modelValue: string
    options: SegmentedOption[]
    disabled?: boolean
    /** Options flow to further rows instead of shrinking. */
    wrap?: boolean
  }>(),
  { disabled: false, wrap: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

// The primitive's payload is its AcceptableValue union; this group
// only ever feeds it strings (a radio has no deselect path), and
// anything else is ignored rather than coerced.
function onUpdate(value: unknown): void {
  if (typeof value === 'string') emit('update:modelValue', value)
}
</script>

<template>
  <RadioGroupRoot
    :aria-labelledby="field?.labelId"
    :model-value="modelValue"
    :disabled="disabled"
    class="inline-flex items-center gap-0.5 rounded border border-border bg-card p-0.5"
    :class="wrap ? 'flex-wrap' : ''"
    @update:model-value="onUpdate"
  >
    <RadioGroupItem
      v-for="option in options"
      :key="option.value"
      :value="option.value"
      :disabled="option.disabled"
      class="flex h-6 min-w-0 items-center gap-1 rounded px-2 text-xs outline-none enabled:hover:bg-foreground/5 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-foreground/5 data-[state=checked]:text-foreground data-[state=unchecked]:text-muted-foreground"
      :class="wrap ? 'shrink-0' : ''"
    >
      <span class="truncate">{{ option.label }}</span>
      <span v-if="option.hint" class="shrink-0 text-3xs text-muted-foreground/60">
        {{ option.hint }}
      </span>
    </RadioGroupItem>
  </RadioGroupRoot>
</template>
