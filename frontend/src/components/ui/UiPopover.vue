<script setup lang="ts">
/**
 * Popover: anchored panel below the trigger. Closes on outside click
 * and Escape. The outside press is taken in capture phase — a
 * bubble-phase channel is blind to every `mousedown.stop` on the way
 * (see UiPopoverMenu). The trigger sits inside the root, so its press
 * is the toggle's business, never a dismissal. The desktop convention
 * (self-drawn layers, no OS popups).
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    align?: 'left' | 'right'
    width?: string
  }>(),
  { align: 'left', width: 'auto' },
)
const emit = defineEmits<{ 'update:open': [open: boolean] }>()

const root = ref<HTMLElement | null>(null)

function close(): void {
  emit('update:open', false)
}

function onDocumentClick(event: MouseEvent): void {
  if (root.value && !root.value.contains(event.target as Node)) close()
}
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.open) close()
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentClick, true)
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentClick, true)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div ref="root" class="relative inline-flex">
    <slot name="trigger" />
    <div
      v-if="open"
      class="absolute top-full z-40 mt-1 rounded-md border border-border bg-popover py-1 text-2xs shadow-2"
      :class="align === 'right' ? 'right-0' : 'left-0'"
      :style="{ minWidth: width === 'auto' ? undefined : width }"
    >
      <slot />
    </div>
  </div>
</template>
