<script setup lang="ts">
import { Database, Download, RefreshCw, Table as TableIcon, X } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { ref } from 'vue'

const filter = ref('status = active')
</script>

<template>
  <DocShell
    name="Icon Button"
    purpose="Icon-only action. sm = toolbar actions (20px); xs = inline embeds inside a taller host row (16px)."
  >
    <DocSection title="Sizes × variants">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-2xs">sm</span>
        <UiIconButton :icon="RefreshCw" title="refresh" />
        <UiIconButton :icon="Download" title="export" />
        <UiIconButton :icon="X" title="delete" variant="danger" />
        <UiIconButton :icon="Download" title="export" disabled />
        <span class="ml-3 text-2xs">xs</span>
        <UiIconButton :icon="RefreshCw" title="refresh" size="xs" />
        <UiIconButton :icon="X" title="close" size="xs" />
      </div>
      <template #notes>
        Icon is fixed at size-3; density comes from padding alone, so the two
        steps read as one family. danger swaps the hover tint to the error
        color. Keyboard focus draws a soft 2px halo (box-shadow: smooth at
        rounded corners, semi-transparent so it sits well on any host
        background) — tab through the row above; mouse clicks show no ring.
      </template>
    </DocSection>

    <DocSection title="Hosted · toolbar (sm)">
      <div class="flex h-7 w-fit items-center gap-0.5 rounded border border-border bg-background px-1">
        <UiIconButton :icon="RefreshCw" title="refresh" />
        <UiIconButton :icon="Download" title="export" />
        <span class="mx-1 h-4 border-l border-border" />
        <UiIconButton :icon="TableIcon" title="columns" />
      </div>
    </DocSection>

    <DocSection title="Hosted · toolbar with field">
      <div class="flex h-9 w-96 items-center gap-1 rounded border border-border bg-card px-1.5">
        <Database class="size-3 shrink-0 text-muted-foreground" />
        <UiInput v-model="filter" compact mono placeholder="filter" class="min-w-0 flex-1" />
        <UiIconButton :icon="RefreshCw" title="run" size="xs" />
      </div>
      <template #notes>
        Inside a 24–36px host row the xs step keeps the row height
        untouched; the icon aligns to the text baseline visually.
      </template>
    </DocSection>

    <DocSection title="Hosted · reveal on hover (xs)">
      <div class="w-64 overflow-hidden rounded border border-border">
        <div class="group flex h-7 cursor-pointer items-center gap-1.5 rounded px-1.5 font-mono text-2xs hover:bg-foreground/5">
          <TableIcon class="size-3 shrink-0 text-primary" />
          <span class="flex-1 truncate">shop.orders</span>
          <span class="opacity-0 group-hover:opacity-100">
            <UiIconButton :icon="X" title="close tab" size="xs" />
          </span>
        </div>
        <div class="flex h-7 cursor-pointer items-center gap-1.5 px-1.5 font-mono text-2xs text-muted-foreground">
          <TableIcon class="size-3 shrink-0" />
          <span class="flex-1 truncate">shop.customers</span>
        </div>
      </div>
      <template #notes>
        Hover the first row: the xs button appears only when its row is
        hovered (opacity on a wrapper span, so the row text never
        reflows).
      </template>
    </DocSection>
  </DocShell>
</template>
