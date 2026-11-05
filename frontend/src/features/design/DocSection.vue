<script setup lang="ts">
/**
 * One demo section inside a reference page: uppercase heading, live
 * demo, optional usage notes underneath.
 */
defineProps<{ title: string }>()
</script>

<template>
  <section class="mb-6">
    <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      {{ title }}
    </h2>
    <slot />
    <p v-if="$slots.notes" class="mt-2 max-w-2xl list-disc text-3xs leading-4 text-muted-foreground/70">
      <slot name="notes" />
    </p>
  </section>
</template>
