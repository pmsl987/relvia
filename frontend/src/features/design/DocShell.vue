<script setup lang="ts">
/**
 * Reference-page template for the design studio: component name, one
 * -line purpose, then sections. Every component doc uses this shell so
 * the pages cannot drift structurally.
 */
defineProps<{ name: string; purpose: string }>()
</script>

<template>
  <section class="p-6">
    <h1 class="mb-1 text-lg font-semibold">{{ name }}</h1>
    <p class="mb-6 max-w-2xl text-xs text-muted-foreground">{{ purpose }}</p>
    <slot />
  </section>
</template>
