<script setup lang="ts">
/**
 * Popover: anchored panel below the trigger. Behavior — outside
 * press, Escape, collision-aware placement, keyboard dismissal —
 * comes from Reka UI's Popover primitive; the trigger element rides
 * the `trigger` slot (merged via as-child) and the panel carries the
 * popover surface. The desktop convention (self-drawn layers, no OS
 * popups).
 */
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'

withDefaults(
  defineProps<{
    open: boolean
    align?: 'left' | 'right'
    width?: string
  }>(),
  { align: 'left', width: 'auto' },
)
const emit = defineEmits<{ 'update:open': [open: boolean] }>()
</script>

<template>
  <PopoverRoot :open="open" @update:open="emit('update:open', $event)">
    <PopoverTrigger as-child>
      <slot name="trigger" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        :align="align === 'left' ? 'start' : 'end'"
        :side-offset="4"
        class="z-40 rounded-md border border-border bg-popover py-1 text-2xs text-foreground shadow-2"
        :style="{ minWidth: width === 'auto' ? undefined : width }"
      >
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
