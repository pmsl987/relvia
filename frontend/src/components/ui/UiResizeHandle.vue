<script setup lang="ts">
/**
 * Resize drag handle: a 4px border-colored bar, muted tint on hover.
 * The direction sets the axis and cursor; positioning and the drag
 * wiring stay with the caller.
 */
defineProps<{ direction: 'col' | 'row' }>()
</script>

<template>
  <div
    class="bg-border transition-colors hover:bg-muted-foreground/60"
    :class="direction === 'col' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'"
  />
</template>
