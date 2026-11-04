<script setup lang="ts">
/**
 * Floating-menu pattern (pattern layer): teleported modal backdrop that
 * closes on click/right-click, and the fixed-position card at the
 * caller's coordinates. Items go in the slot as UiPopoverItem rows —
 * this component owns placement and dismissal, not item content.
 */
defineProps<{
  open: boolean
  x: number
  y: number
}>()

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <Teleport to="body">
    <template v-if="open">
      <div
        class="fixed inset-0 z-40"
        @click="emit('close')"
        @contextmenu.prevent="emit('close')"
      />
      <div
        class="fixed z-50 rounded-md border border-border bg-card p-0.5 text-2xs shadow-2"
        :style="{ left: `${x}px`, top: `${y}px` }"
      >
        <slot />
      </div>
    </template>
  </Teleport>
</template>
