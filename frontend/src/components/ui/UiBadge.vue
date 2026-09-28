<script setup lang="ts">
withDefaults(defineProps<{ variant?: 'primary' | 'muted' | 'info' }>(), { variant: 'muted' })
</script>

<template>
  <span
    class="inline-flex items-center rounded px-1 text-[10px] leading-4 font-semibold"
    :class="{
      'bg-primary/15 text-primary': variant === 'primary',
      'bg-muted text-muted-foreground': variant === 'muted',
      'bg-info/15 text-info': variant === 'info',
    }"
  >
    <slot />
  </span>
</template>
