<script setup lang="ts">
/**
 * One row of a keyboard-walked option list (pattern layer): the row
 * shape shared by select popups, combobox pickers, and completion
 * lists — full-width, inset, `px-2 py-1`, hover wash when inactive,
 * and the accent fill on the walked row (`active`). Behavior stays with
 * the host: the press handling (a kept focus vs a plain click) and the
 * hover model (mouseenter vs mousemove vs keyboard only) ride the
 * fallthrough — hosts differ there by interaction model, never shape.
 * mono fits identifier-ish rows; muted dims planned/secondary entries.
 * Distinct from UiPopoverItem (menu rows): a menu has no walked state,
 * so its rows keep their own shape.
 */
withDefaults(defineProps<{ active?: boolean; muted?: boolean; mono?: boolean }>(), {
  active: false,
  muted: false,
  mono: false,
})
</script>

<template>
  <button
    type="button"
    class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left"
    :class="[
      active ? 'bg-accent' : 'hover:bg-foreground/5',
      muted ? 'text-muted-foreground/60' : '',
      mono ? 'font-mono' : '',
    ]"
  >
    <slot />
  </button>
</template>
