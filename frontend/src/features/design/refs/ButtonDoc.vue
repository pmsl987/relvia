<script setup lang="ts">
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
</script>

<template>
  <DocShell name="Button" purpose="The action control. Variant encodes weight, not color decoration.">
    <DocSection title="Variants × sizes">
      <div class="flex flex-wrap items-center gap-2">
        <UiButton variant="primary">primary</UiButton>
        <UiButton variant="default">default</UiButton>
        <UiButton variant="ghost">ghost</UiButton>
        <UiButton variant="danger">danger</UiButton>
        <UiButton variant="primary" disabled>disabled</UiButton>
      </div>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <UiButton variant="primary" size="sm">primary sm</UiButton>
        <UiButton variant="default" size="sm">default sm</UiButton>
        <UiButton variant="ghost" size="sm">ghost sm</UiButton>
        <UiButton variant="danger" size="sm">danger sm</UiButton>
      </div>
      <template #notes>
        Desktop form: every variant is a compact filled block (12px text,
        4px radius, 26px). default is a light block with a thin border — a
        sibling of the inputs, not a text label. ghost lives in chrome
        strips only (toolbars, tab bars). danger: irreversible operations,
        always with a confirming step. All variants carry the border
        (transparent where invisible) so mixed rows share one text baseline.
      </template>
    </DocSection>

    <DocSection title="Primary fill level">
      <div class="flex flex-wrap items-center gap-3">
        <div class="flex items-center gap-2">
          <span class="text-3xs text-muted-foreground">85%</span>
          <UiButton variant="primary">Save</UiButton>
        </div>
        <div class="flex items-center gap-2">
          <span class="text-3xs text-muted-foreground">100%</span>
          <button class="inline-flex cursor-pointer items-center justify-center gap-1 rounded border border-transparent bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">
            Save
          </button>
        </div>
        <!-- the other blue residents for reference: selection + FK -->
        <div class="ml-3 flex items-center gap-2 rounded px-2 py-1 text-xs">
          <span class="text-3xs text-muted-foreground">selection/FK&nbsp;</span>
          <span class="rounded bg-primary px-2 py-1 text-xs text-primary-foreground">row</span>
          <span class="text-primary underline decoration-dashed underline-offset-2">user_id</span>
        </div>
      </div>
      <template #notes>
        The 85% fill predates the desktop rework — full saturation read
        heavy on the old 34px block. At 26px both work; 100% restores one
        single blue across buttons, row selection, and FK text (no two-tone
        blue). Compare against the selection/FK swatches on the right.
      </template>
    </DocSection>
  </DocShell>
</template>
