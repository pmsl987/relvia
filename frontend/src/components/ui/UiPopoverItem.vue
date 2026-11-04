<script setup lang="ts">
/**
 * One row of a popover menu: the inset-hover shape shared by every
 * menu (pattern layer). mono fits identifier-ish rows (table names).
 */
withDefaults(defineProps<{ mono?: boolean }>(), { mono: false })
</script>

<template>
  <button
    class="mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-left hover:bg-accent"
    :class="mono ? 'font-mono' : ''"
  >
    <slot />
  </button>
</template>
