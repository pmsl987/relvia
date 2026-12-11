<script setup lang="ts">
/**
 * Floating-menu pattern (pattern layer): the fixed-position card at the
 * caller's coordinates, dismissed by Escape, a press outside the card, or
 * any scroll (the card is screen-anchored; scrolling would detach it from
 * the anchor it points at).
 * No backdrop overlay — it would consume the hover events a menubar
 * needs for open-then-sweep title switching. Toggle-style callers hand
 * their trigger element over via `trigger`: the dismissal ignores
 * presses there and leaves the trigger's click to toggle the menu.
 * The outside press is taken in capture phase — a bubble-phase channel
 * was blind to every `mousedown.stop`, so a press on a menubar title
 * never closed the open menus and stacked a second card. Items go in
 * the slot as UiPopoverItem rows; this component owns placement and
 * dismissal, not item content — callers hand over raw anchor
 * coordinates and never pre-compensate for overflow: a card that would
 * cross the viewport's edge flips above / shrinks back inside itself.
 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  x: number
  y: number
  /** The menu's toggle button, when it has one — a press there is the
   *  trigger's click's business, never a dismissal. */
  trigger?: HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const card = ref<HTMLElement | null>(null)

const MARGIN = 8

// Placement runs after the card renders (its size depends on the slot);
// the card stays hidden until then so it never flashes at the raw spot.
const pos = ref<{ left: number; top: number } | null>(null)

async function place(): Promise<void> {
  await nextTick()
  const rect = card.value?.getBoundingClientRect()
  if (!rect) return
  const flipUp = props.y + rect.height > window.innerHeight - MARGIN
  const flipLeft = props.x + rect.width > window.innerWidth - MARGIN
  pos.value = {
    left: flipLeft ? Math.max(MARGIN, props.x - rect.width) : props.x,
    top: flipUp ? Math.max(MARGIN, props.y - rect.height) : props.y,
  }
}

watch(
  () => [props.open, props.x, props.y],
  ([open]) => {
    pos.value = null
    if (open) void place()
  },
  { immediate: true },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

function onPointerDown(event: MouseEvent): void {
  const target = event.target as Node
  if (card.value?.contains(target)) return
  if (props.trigger?.contains(target)) return
  emit('close')
}

// Scroll does not bubble; capture on document sees it from any scrollable
// container, so every open menu detaches on scroll, not just this one.
// Exempt: scrolls inside the card itself (the card is fixed — its own
// scrolling moves nothing) and editor-internal scrolls (input caret
// reveal) — neither can shift the anchor.
function onAnyScroll(event: Event): void {
  if (event.target instanceof Node && card.value?.contains(event.target)) return
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
    return
  }
  emit('close')
}

watch(
  () => props.open,
  (open) => {
    document.removeEventListener('keydown', onKeydown)
    document.removeEventListener('mousedown', onPointerDown, true)
    document.removeEventListener('scroll', onAnyScroll, true)
    if (open) {
      document.addEventListener('keydown', onKeydown)
      document.addEventListener('mousedown', onPointerDown, true)
      document.addEventListener('scroll', onAnyScroll, true)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('mousedown', onPointerDown, true)
  document.removeEventListener('scroll', onAnyScroll, true)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="card"
      class="invisible fixed z-50 rounded-md border border-border bg-popover/90 p-1 text-3xs text-foreground shadow-2 backdrop-blur-md"
      :class="pos ? 'visible' : ''"
      :style="pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : undefined"
    >
      <slot />
    </div>
  </Teleport>
</template>
