<script setup lang="ts">
withDefaults(
  defineProps<{
    variant?: 'primary' | 'default' | 'ghost' | 'danger'
    size?: 'sm' | 'md'
    disabled?: boolean
    type?: 'button' | 'submit'
  }>(),
  { variant: 'default', size: 'md', type: 'button' },
)
</script>

<template>
  <button
    :type="type"
    :disabled="disabled"
    class="inline-flex cursor-pointer items-center justify-center gap-1 rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50"
    :class="{
      'bg-primary text-primary-foreground hover:opacity-90': variant === 'primary',
      'border border-border hover:bg-accent': variant === 'default',
      'hover:bg-accent': variant === 'ghost',
      'text-error hover:bg-error/10': variant === 'danger',
      'px-2 py-1 text-xs': size === 'sm',
      'px-3 py-1.5 text-sm': size === 'md',
    }"
  >
    <slot />
  </button>
</template>
