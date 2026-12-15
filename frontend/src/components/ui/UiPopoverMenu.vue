<script setup lang="ts">
/**
 * Point-anchored menu (pattern layer): the Reka dropdown menu with a
 * hidden zero-size trigger pinned at the caller's coordinates — the
 * virtual-anchor pattern for menus that open from logic (a canvas
 * node, a cell, a text-edit point) rather than from a standing
 * button. Controlled open: `open` in, every primitive-driven close
 * (Escape, outside press, item pick) lands on `close` for the caller
 * to unmount. Collision-aware placement replaces the old flip math.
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

defineProps<{
  open: boolean
  x: number
  y: number
}>()

const emit = defineEmits<{ close: [] }>()

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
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
      <DropdownMenuContent as-child :side-offset="2">
        <div :class="MENU_CARD_CLASS">
          <slot />
        </div>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
