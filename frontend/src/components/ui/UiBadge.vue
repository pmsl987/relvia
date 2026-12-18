<script setup lang="ts">
withDefaults(defineProps<{ variant?: 'primary' | 'muted' | 'info' }>(), { variant: 'muted' })
</script>

<template>
  <span
    class="inline-flex items-center rounded px-1 text-3xs leading-4 font-semibold"
    :class="{
      'bg-primary/12 text-primary': variant === 'primary',
      'bg-muted text-muted-foreground': variant === 'muted',
      'bg-info/12 text-info-text': variant === 'info',
    }"
  >
    <slot />
  </span>
</template>
