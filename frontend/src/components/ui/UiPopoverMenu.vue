<script setup lang="ts">
/**
 * Floating-menu pattern (pattern layer): the fixed-position card at the
 * caller's coordinates, dismissed by Escape or a press outside the card.
 * No backdrop overlay — it would swallow the hover events a menubar
 * needs for open-then-sweep title switching. Toggle-style callers must
 * stopPropagation on their trigger's mousedown or the closing press
 * would immediately reopen on the same click. Items go in the slot as
 * UiPopoverItem rows; this component owns placement and dismissal, not
 * item content.
 */
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  x: number
  y: number
}>()

const emit = defineEmits<{ close: [] }>()

const card = ref<HTMLElement | null>(null)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

function onPointerDown(event: MouseEvent): void {
  if (card.value?.contains(event.target as Node)) return
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    document.removeEventListener('keydown', onKeydown)
    document.removeEventListener('mousedown', onPointerDown)
    if (open) {
      document.addEventListener('keydown', onKeydown)
      document.addEventListener('mousedown', onPointerDown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('mousedown', onPointerDown)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="card"
      class="fixed z-50 rounded-md border border-border bg-popover/90 p-1 text-2xs text-foreground shadow-3 backdrop-blur-md"
      :style="{ left: `${x}px`, top: `${y}px` }"
    >
      <slot />
    </div>
  </Teleport>
</template>
