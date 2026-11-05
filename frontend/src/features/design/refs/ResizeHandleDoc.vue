<script setup lang="ts">
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
</script>

<template>
  <DocShell name="Resize Handle" purpose="The 1px draggable divider between panels. Hover shows the intent.">
    <DocSection title="Directions">
      <div class="flex h-16 w-fit items-stretch rounded-md border border-border">
        <div class="flex w-32 items-center justify-center text-xs text-muted-foreground">sidebar</div>
        <UiResizeHandle direction="col" />
        <div class="flex w-40 items-center justify-center text-xs text-muted-foreground">content</div>
      </div>
      <div class="mt-2 flex w-72 flex-col rounded-md border border-border">
        <div class="flex h-12 items-center justify-center text-xs text-muted-foreground">editor</div>
        <UiResizeHandle direction="row" />
        <div class="flex h-12 items-center justify-center text-xs text-muted-foreground">results</div>
      </div>
      <template #notes>
        col = vertical bar (panels side by side), row = horizontal bar
        (stacked panels). Hosts own the drag math, clamp, and persistence;
        the handle is visuals only.
      </template>
    </DocSection>
  </DocShell>
</template>
