<script setup lang="ts">
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiTooltip from '@/components/ui/UiTooltip.vue'
</script>

<template>
  <DocShell
    name="Tooltip"
    purpose="Hover/focus hint on the popover surface. Behavior from the Reka UI Tooltip primitive, chrome from the tokens. A tooltip carries a name or a state — why an action is unavailable — never actions or rich content."
  >
    <DocSection title="Placement">
      <div class="flex flex-wrap items-center gap-2">
        <UiTooltip text="opens above">
          <UiButton variant="default" size="sm">top</UiButton>
        </UiTooltip>
        <UiTooltip text="opens below" side="bottom">
          <UiButton variant="default" size="sm">bottom</UiButton>
        </UiTooltip>
        <UiTooltip text="opens to the left" side="left">
          <UiButton variant="default" size="sm">left</UiButton>
        </UiTooltip>
        <UiTooltip text="opens to the right" side="right">
          <UiButton variant="default" size="sm">right</UiButton>
        </UiTooltip>
      </div>
      <template #notes>
        Shows on hover and on keyboard focus; flips away from the
        viewport edge instead of clipping. Delay 300ms. The `text` prop
        is the only content — rich or interactive content belongs to a
        popover.
      </template>
    </DocSection>

    <DocSection title="Disabled triggers">
      <div class="flex flex-wrap items-center gap-2">
        <UiTooltip text="unavailable while the query runs">
          <span class="inline-flex cursor-not-allowed">
            <UiButton variant="default" size="sm" disabled>wrapped trigger</UiButton>
          </span>
        </UiTooltip>
        <UiButton variant="default" size="sm" disabled>unwrapped trigger</UiButton>
      </div>
      <template #notes>
        A disabled control swallows pointer events, so its tooltip
        never fires — the trigger must sit on a plain wrapper span
        around it (left). That restores the hover hint; keyboard focus
        never reaches a disabled control, so there the hint stays
        hover-only. The unwrapped button on the right is the
        anti-pattern: no hover, no hint.
      </template>
    </DocSection>
  </DocShell>
</template>
