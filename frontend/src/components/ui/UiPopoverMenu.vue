<script setup lang="ts">
/**
 * Floating-menu pattern (pattern layer): teleported modal backdrop that
 * closes on click/right-click/Escape, and the fixed-position card at
 * the caller's coordinates. Items go in the slot as UiPopoverItem rows
 * — this component owns placement and dismissal, not item content.
 */
import { onBeforeUnmount, watch } from 'vue'

const props = defineProps<{
  open: boolean
  x: number
  y: number
}>()

const emit = defineEmits<{ close: [] }>()

// Escape dismisses while open (the backdrop itself only sees clicks).
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

watch(
  () => props.open,
  (open) => {
    document.removeEventListener('keydown', onKeydown)
    if (open) document.addEventListener('keydown', onKeydown)
  },
  { immediate: true },
)

onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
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
        class="fixed z-50 rounded-lg border border-border bg-popover/90 p-1 text-2xs shadow-3 backdrop-blur-md"
        :style="{ left: `${x}px`, top: `${y}px` }"
      >
        <slot />
      </div>
    </template>
  </Teleport>
</template>
