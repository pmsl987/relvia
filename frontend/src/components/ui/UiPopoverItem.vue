<script setup lang="ts">
/**
 * One row of a popover menu: the inset-hover shape shared by every
 * menu (pattern layer). mono fits identifier-ish rows (table names);
 * danger marks destructive entries with its own error-tinted hover;
 * disabled rows read as unavailable and swallow their click.
 */
withDefaults(defineProps<{ mono?: boolean; danger?: boolean; disabled?: boolean }>(), {
  mono: false,
  danger: false,
  disabled: false,
})
</script>

<template>
  <button
    :disabled="disabled"
    class="flex w-full items-center gap-1.5 whitespace-nowrap rounded px-2 py-1.5 text-left"
    :class="[
      disabled
        ? 'cursor-default text-muted-foreground/60'
        : 'cursor-pointer hover:bg-foreground/5',
      mono ? 'font-mono' : '',
      danger ? 'text-error-text hover:bg-error/10' : '',
    ]"
  >
    <slot />
  </button>
</template>
