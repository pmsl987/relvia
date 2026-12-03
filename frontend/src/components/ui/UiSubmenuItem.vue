<script setup lang="ts">
/**
 * A popover-menu row expanding a submenu on hover (pattern layer).
 * The flyout renders inside the parent card's DOM subtree (the card's
 * outside-press dismissal keeps owning it) as an absolute layer — the
 * card's backdrop-filter makes it the containing block, so the flyout
 * positions against the card, never the viewport, and cannot widen it.
 */
import { nextTick, ref } from 'vue'
import { ChevronRight } from 'lucide-vue-next'

const MARGIN = 8

const root = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLDivElement | null>(null)
const active = ref(false)
const pos = ref<{ left: string; top: string } | null>(null)

// Placement runs after the panel renders (its size depends on the
// slot); the panel stays hidden until then so it never flashes at the
// raw spot. nextTick alone occasionally races the v-if mount in
// headless runs — one rAF settles it. The panel is absolute against
// the card: the card's backdrop-filter makes it the containing block
// for fixed descendants, so viewport coordinates would come out offset.
async function place(): Promise<void> {
  await nextTick()
  if (!panel.value) await new Promise((resolve) => requestAnimationFrame(resolve))
  const anchor = root.value?.getBoundingClientRect()
  const rect = panel.value?.getBoundingClientRect()
  const base = panel.value?.offsetParent?.getBoundingClientRect()
  if (!anchor || !rect || !base) return
  const flipLeft = anchor.right + rect.width > window.innerWidth - MARGIN
  const left = Math.max(
    MARGIN,
    flipLeft ? anchor.left - rect.width : anchor.right,
  )
  const top = Math.max(MARGIN, Math.min(anchor.top, window.innerHeight - MARGIN - rect.height))
  pos.value = { left: `${left - base.left}px`, top: `${top - base.top}px` }
}

function open(): void {
  if (active.value) return
  active.value = true
  void place()
}

function close(event: MouseEvent): void {
  // Moving into the flyout (a DOM child, though visually detached)
  // must not close it.
  if (panel.value?.contains(event.relatedTarget as Node)) return
  active.value = false
  pos.value = null
}
</script>

<template>
  <button
    ref="root"
    class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-left hover:bg-foreground/5"
    @mouseenter="open"
    @mouseleave="close"
    @focus="open"
  >
    <slot />
    <ChevronRight class="ml-auto size-2.5 shrink-0" />
    <div
      v-if="active"
      ref="panel"
      class="absolute rounded-md border border-border bg-popover/90 p-1 text-3xs text-foreground shadow-2 backdrop-blur-md"
      :class="pos ? 'visible' : 'invisible'"
      :style="pos ?? undefined"
    >
      <slot name="submenu" />
    </div>
  </button>
</template>
