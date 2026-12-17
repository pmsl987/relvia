<script setup lang="ts">
/**
 * Point-anchored menu (pattern layer): the Reka dropdown menu with a
 * hidden zero-size trigger pinned at the caller's coordinates — the
 * virtual-anchor pattern for menus that open from logic (a canvas
 * node, a cell, a text-edit point) rather than from a standing
 * button. Controlled open: `open` in, every primitive-driven close
 * (Escape, outside press, item pick) lands on `close` for the caller
 * to unmount. Collision-aware placement replaces the old flip math.
 * The content start-aligns to the point — a right-click menu opens
 * down-right from the pointer — not reka's popper default of center.
 * Trigger-anchored callers (a corner button, a menubar title) use the
 * DropdownMenu / Menubar families directly and skip this shell.
 */
import {
  DropdownMenuContent,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui'
import { MENU_CARD_CLASS } from './menuSurface'

const props = defineProps<{
  open: boolean
  x: number
  y: number
  /** Where DOM focus returns on close. Reka's menu refocuses its own
   *  trigger on close — here the hidden zero-size point, a dead end
   *  for the keyboard flow — unless the event is prevented and the
   *  target focused. Absent keeps reka's default. */
  focusReturn?: HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}

function onCloseAutoFocus(event: Event): void {
  const target = props.focusReturn
  if (!target) return
  event.preventDefault()
  target.focus({ preventScroll: true })
}
</script>

<template>
  <DropdownMenuRoot :open="open" @update:open="onOpenChange">
    <DropdownMenuTrigger
      class="fixed z-40 h-0 w-0 cursor-default outline-none"
      :style="{ left: `${x}px`, top: `${y}px` }"
      aria-hidden="true"
      tabindex="-1"
    />
    <DropdownMenuPortal>
      <DropdownMenuContent
        as-child
        align="start"
        :side-offset="2"
        @close-auto-focus="onCloseAutoFocus"
      >
        <div :class="MENU_CARD_CLASS">
          <slot />
        </div>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
