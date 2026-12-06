<script setup lang="ts">
/**
 * One labeled form row: the label in a fixed-width leading column,
 * the control fills the rest. The horizontal form's single grammar —
 * label width, type scale, and spacing live here so every form reads
 * the same. `staged` marks a row whose value diverges from its current
 * source: the label turns the success text tone (the changed-cell
 * tint's text-level sibling — a row-wide pass would bleed across rows
 * sharing one background; a bar would shift the row's layout).
 *
 * The row sits beside px-locked surfaces (the grid's 28px rows, the
 * preview bar), so its own box is px-locked the same way: a rem box
 * here would breathe with the UI zoom against the grid's fixed rows.
 * The label uses the same type step as the controls — the form reads
 * as one surface, not a caption column beside an editor column.
 */
withDefaults(
  defineProps<{
    label: string
    /** The row's value diverges from its current source (an unsaved
     *  edit above this form's own surface). */
    staged?: boolean
    disabled?: boolean
  }>(),
  { staged: false, disabled: false },
)

const ROW_PX = 28
</script>

<template>
  <div
    class="flex items-center gap-2 rounded px-1"
    :style="{ height: ROW_PX + 'px' }"
  >
    <span
      class="w-24 shrink-0 truncate text-2xs"
      :class="staged ? 'text-success-text' : 'text-muted-foreground'"
    >{{ label }}</span>
    <div class="flex min-w-0 flex-1 items-center gap-2" :class="disabled ? 'opacity-60' : ''">
      <slot />
    </div>
  </div>
</template>
