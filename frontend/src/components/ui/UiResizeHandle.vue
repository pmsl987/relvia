<script setup lang="ts">
/**
 * Resize drag handle: the grab zone stays the full 4px bar and is
 * painted in the pane color (bg-card) so the frame tone behind it
 * never bleeds through; the visible seam is a 1px line set flush at
 * the content-side edge of the zone (right edge vertical, top edge
 * horizontal), so the neighboring pane's white ends at the line
 * instead of past it. `align="start"` mirrors the line to the other
 * edge — for handles whose content pane sits on the opposite side
 * (the inspector dock: main content on the left, so the line hugs
 * the main pane's edge instead of the dock's). Hover expands the
 * line across the full zone and darkens it — the grab affordance
 * without the hit area ever shrinking. The direction sets the axis
 * and cursor; positioning and the drag wiring stay with the caller.
 */
withDefaults(defineProps<{ direction: 'col' | 'row'; align?: 'start' | 'end' }>(), {
  align: 'end',
})
</script>

<template>
  <div
    class="group relative bg-card"
    :class="direction === 'col' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'"
  >
    <div
      class="absolute bg-seam transition-colors group-hover:bg-muted-foreground/60"
      :class="
        direction === 'col'
          ? align === 'start'
            ? 'inset-y-0 left-0 w-px group-hover:w-full'
            : 'inset-y-0 right-0 w-px group-hover:w-full'
          : align === 'start'
            ? 'top-0 inset-x-0 h-px group-hover:h-full'
            : 'inset-x-0 top-0 h-px group-hover:h-full'
      "
    />
  </div>
</template>
