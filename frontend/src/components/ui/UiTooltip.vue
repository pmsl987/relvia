<script setup lang="ts">
/**
 * Tooltip: a hover/focus hint on the popover surface treatment. The
 * behaviors — show on hover and keyboard focus, flip away from the
 * viewport edge, portal layering — come from Reka UI's Tooltip
 * primitive; the chrome is the design tokens'. Content is a single
 * plain string via `text`: a tooltip carries a name or a state, never
 * actions or rich content — those belong to a popover. Each instance
 * carries its own provider: tooltips are few, and the component stays
 * self-contained without an app-wide provider.
 */
import {
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipRoot,
  TooltipTrigger,
} from 'reka-ui'

withDefaults(
  defineProps<{
    text: string
    /** Which side of the trigger the bubble opens on; it flips away
     *  from the viewport edge on its own. */
    side?: 'top' | 'right' | 'bottom' | 'left'
  }>(),
  { side: 'top' },
)
</script>

<template>
  <TooltipProvider :delay-duration="300">
    <TooltipRoot>
      <TooltipTrigger as-child>
        <slot />
      </TooltipTrigger>
      <TooltipPortal>
        <TooltipContent
          :side="side"
          :side-offset="6"
          class="z-50 max-w-60 rounded-md border border-border bg-popover px-2 py-1 text-2xs text-foreground shadow-2"
        >
          {{ text }}
        </TooltipContent>
      </TooltipPortal>
    </TooltipRoot>
  </TooltipProvider>
</template>
