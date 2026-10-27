<script setup lang="ts">
/**
 * Overlay: translucent busy layer covering the nearest positioned
 * ancestor. Blocks all input beneath it; the caller supplies the
 * content (spinner, progress, …).
 */
</script>

<template>
  <div class="absolute inset-0 z-20 flex items-center justify-center bg-background/85">
    <slot />
  </div>
</template>
