<script setup lang="ts">
/**
 * The parts overlays' shared shell: the anchored popover box — the
 * anchor math (below, flipped above near the window's bottom edge,
 * the anchor cell's width as the floor), the outside-press close, and
 * the two-level Escape (the open word list retires first). The rows
 * are the slot content; the word list comes in as a prop.
 */
import { nextTick, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { overlayPosition } from '@/components/grid/overlayAnchor'

/** The shell-facing slice of a word list: the Escape's first level
 *  (an open list retires first) and the inside-press retirement. */
export interface OverlayWordListHandle {
  open: Ref<number | string | null>
  retire: () => void
  holdsPress: (target: Node) => boolean
}

const props = defineProps<{
  /** The anchoring cell's box: the popover aligns to it (left edge,
   *  width) and opens below, flipped above near the window's bottom
   *  edge — the combobox list's anchoring approach. */
  anchor: { left: number; top: number; right: number; bottom: number }
  /** The rows' word-list session — the Escape's first level and the
   *  inside-press retirement; null when the rows carry no list. */
  wordList: OverlayWordListHandle | null
}>()

const emit = defineEmits<{ close: [] }>()

const shellEl = ref<HTMLElement | null>(null)
const position = ref({ left: 0, top: 0 })
const shellMinWidth = ref(0)
const shellMaxWidth = ref(0)
const placed = ref(false)

// Anchored once on mount: the shell width follows its content (the
// word list fits without truncation) with the anchor cell's width as
// the floor; position waits one patch so the measured box drives the
// flip and the horizontal clamp. The shell does not follow a moving
// cell (a scroll under it closes it — the outside-press guard below).
onMounted(() => {
  const frame = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  shellMinWidth.value = Math.max(props.anchor.right - props.anchor.left, 280)
  shellMaxWidth.value = Math.max(0, frame.right - props.anchor.left - 8)
  void nextTick(() => {
    const box = shellEl.value?.getBoundingClientRect()
    if (box === undefined) return
    position.value = overlayPosition(props.anchor, frame, { width: box.width, height: box.height })
    placed.value = true
  })
  window.addEventListener('pointerdown', onWindowPointerDown, true)
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onWindowPointerDown, true)
  window.removeEventListener('keydown', onWindowKeydown)
})

function onWindowPointerDown(event: PointerEvent): void {
  const target = event.target as Node
  // An open select's dropdown is portal'd to body — outside shellEl
  // by construction, but part of the shell's surface; the pick must
  // land before any close.
  const insidePopper =
    target instanceof Element &&
    target.closest('[data-reka-popper-content-wrapper]') !== null
  if (shellEl.value?.contains(target) || insidePopper) {
    // inside the shell: a press off the open word list retires the
    // list; a press outside the shell retires the popover
    if (props.wordList && !props.wordList.holdsPress(target)) props.wordList.retire()
    return
  }
  emit('close')
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (props.wordList?.open.value !== null && props.wordList !== null) {
    props.wordList!.retire() // the word list closes first
    return
  }
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="shellEl"
      class="fixed z-50 w-max rounded-md border border-border bg-popover/95 shadow-2 backdrop-blur-md"
      :style="{ left: position.left + 'px', top: position.top + 'px', 'min-width': shellMinWidth + 'px', 'max-width': shellMaxWidth + 'px', visibility: placed ? 'visible' : 'hidden' }"
    >
      <slot />
    </div>
  </Teleport>
</template>
