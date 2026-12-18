<script setup lang="ts">
/**
 * One row of a menu (shape layer): the inset shape shared by every
 * menu item. Behavior — keyboard highlight, selection, typeahead,
 * disabling — comes from the Reka menu item this shape merges onto
 * via `as-child`: the highlight rides the item's data-highlighted,
 * the disabled state its data-disabled. mono fits identifier-ish
 * rows (table names); danger marks destructive entries.
 */
withDefaults(defineProps<{ mono?: boolean; danger?: boolean; muted?: boolean }>(), {
  mono: false,
  danger: false,
  muted: false,
})
</script>

<template>
  <button
    type="button"
    class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-left data-[disabled]:cursor-default data-[disabled]:text-muted-foreground/60"
    :class="[
      mono ? 'font-mono' : '',
      muted ? 'text-muted-foreground/60' : '',
      danger
        ? 'text-error-text data-[highlighted]:bg-error/10'
        : 'data-[highlighted]:bg-foreground/5',
    ]"
  >
    <slot />
  </button>
</template>
