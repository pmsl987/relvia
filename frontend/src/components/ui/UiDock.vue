<script setup lang="ts">
/**
 * Dockable panel shell (pattern layer): header with title and close,
 * the drag handle on the free edge, and the caller's view in the slot.
 * Right docks participate in layout; bottom docks overlay the content
 * column's lower edge — nothing above them reflows while they are
 * resized, and hosts clamp their own drags against the dock's top.
 * Owns the drag interaction only; visibility and persistence stay with
 * the store.
 */
import { onBeforeUnmount, ref } from 'vue'
import { X } from 'lucide-vue-next'
import UiIconButton from './UiIconButton.vue'
import UiResizeHandle from './UiResizeHandle.vue'

const props = defineProps<{
  open: boolean
  /** Which screen edge the dock attaches to. */
  edge: 'right' | 'bottom'
  size: number
  title: string
  /** Tooltip for the close affordance (caller-localized). */
  closeTitle: string
}>()

const emit = defineEmits<{
  close: []
  resize: [size: number]
  /** Drag finished — the caller persists once. */
  resized: []
}>()

const panel = ref<HTMLElement | null>(null)
let dragging = false
let base = 0

function onDragStart(event: MouseEvent): void {
  event.preventDefault()
  const rect = panel.value?.getBoundingClientRect()
  if (!rect) return
  base = props.edge === 'right' ? rect.right : rect.bottom
  dragging = true
}

function onDragMove(event: MouseEvent): void {
  if (!dragging) return
  emit('resize', props.edge === 'right' ? base - event.clientX : base - event.clientY)
}

function onDragEnd(): void {
  if (!dragging) return
  dragging = false
  emit('resized')
}

document.addEventListener('mousemove', onDragMove)
document.addEventListener('mouseup', onDragEnd)
onBeforeUnmount(() => {
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', onDragEnd)
})
</script>

<template>
  <template v-if="open">
    <!-- right dock: layout flow, handle on the free (left) edge -->
    <UiResizeHandle
      v-if="edge === 'right'"
      direction="col"
      class="shrink-0"
      @mousedown="onDragStart"
    />
    <aside
      ref="panel"
      class="flex flex-col overflow-hidden bg-card"
      :class="
        edge === 'right'
          ? 'shrink-0 border-l border-border'
          : 'absolute inset-x-0 bottom-0 z-30 border-t border-border shadow-overlay'
      "
      :style="edge === 'right' ? { width: size + 'px' } : { height: size + 'px' }"
    >
      <!-- bottom dock: overlay form, handle sits on the panel's own top -->
      <UiResizeHandle
        v-if="edge === 'bottom'"
        direction="row"
        class="shrink-0"
        @mousedown="onDragStart"
      />
      <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
        <span class="truncate font-mono text-2xs font-semibold">{{ title }}</span>
        <UiIconButton :icon="X" :title="closeTitle" @click="emit('close')" />
      </div>
      <slot />
    </aside>
  </template>
</template>
