<script lang="ts">
// Module-scope counter: every control gets its own radio group name —
// a shared name would couple arrow-key movement across instances.
let uidCounter = 0
</script>

<script setup lang="ts">
/**
 * Segmented control: mutually exclusive options, every option visible
 * at once with its muted hint (a count or a badge) — nothing hides in
 * a dropdown. One row comfortably holds about three options; `wrap`
 * lets a longer set flow to further rows instead of shrinking (the
 * many-short-labels form). Every option is a painted segment over a
 * sr-only native radio: the native input keeps label toggling,
 * arrow-key movement, and screen-reader semantics (the UiCheckbox
 * precedent), the paint keeps the token system. Open-ended or
 * free-form option sets belong to UiSelect.
 */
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

const groupName = `ui-segmented-${++uidCounter}`
</script>

<template>
  <div
    class="inline-flex items-center gap-0.5 rounded border border-border bg-card p-0.5"
    :class="wrap ? 'flex-wrap' : ''"
  >
    <label
      v-for="option in options"
      :key="option.value"
      class="flex h-6 min-w-0 items-center gap-1 rounded px-2 text-xs"
      :class="[
        wrap ? 'shrink-0' : '',
        // The selected segment shares the ghost button's latched
        // background — the same color a hover paints, so the selection
        // reads steady while the pointer moves across the row (accent
        // is a full step darker).
        option.value === modelValue
          ? 'bg-foreground/5 text-foreground'
          : 'text-muted-foreground',
        option.disabled || disabled
          ? 'cursor-not-allowed opacity-50'
          : 'cursor-pointer hover:bg-foreground/5',
      ]"
    >
      <input
        type="radio"
        class="sr-only"
        :name="groupName"
        :value="option.value"
        :checked="option.value === modelValue"
        :disabled="option.disabled || disabled"
        @change="emit('update:modelValue', option.value)"
      />
      <span class="truncate">{{ option.label }}</span>
      <span v-if="option.hint" class="shrink-0 text-3xs text-muted-foreground/60">
        {{ option.hint }}
      </span>
    </label>
  </div>
</template>
