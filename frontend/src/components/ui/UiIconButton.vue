<script setup lang="ts">
/**
 * Icon-only action button. Two density steps only: sm for toolbar
 * actions (20px), xs for inline embeds inside a taller host row — tab
 * close, tree rows (16px). title is mandatory: it drives the tooltip
 * and the accessible label.
 */
import type { Component } from 'vue'

withDefaults(
  defineProps<{
    icon: Component
    title: string
    size?: 'sm' | 'xs'
    variant?: 'ghost' | 'danger'
    disabled?: boolean
  }>(),
  { size: 'sm', variant: 'ghost', disabled: false },
)
</script>

<template>
  <button
    :title="title"
    :aria-label="title"
    :disabled="disabled"
    class="inline-flex cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-50"
    :class="{
      'p-1': size === 'sm',
      'p-0.5': size === 'xs',
      'hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10': variant === 'ghost',
      'hover:bg-error/10 hover:text-error-text active:bg-error/20': variant === 'danger',
    }"
  >
    <component :is="icon" class="size-3" />
  </button>
</template>
