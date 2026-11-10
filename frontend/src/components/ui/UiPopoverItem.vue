<script setup lang="ts">
/**
 * One row of a popover menu: the inset-hover shape shared by every
 * menu (pattern layer). mono fits identifier-ish rows (table names).
 */
withDefaults(defineProps<{ mono?: boolean }>(), { mono: false })
</script>

<template>
  <button
    class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1.5 text-left hover:bg-foreground/5"
    :class="mono ? 'font-mono' : ''"
  >
    <slot />
  </button>
</template>
