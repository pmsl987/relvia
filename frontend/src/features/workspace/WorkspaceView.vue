<script setup lang="ts">
/**
 * The main workspace: tab strip over pane content. v1 renders one pane;
 * the pane-tree layout (D14) grows from here.
 */
import { nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from 'lucide-vue-next'
import TableTab from './TableTab.vue'
import { useTabDrag } from './useTabDrag'
import { useWorkspaceStore } from '@/stores/workspace'

const { t } = useI18n()
const workspace = useWorkspaceStore()

const tabStrip = ref<HTMLElement | null>(null)
const { draggingTabId, insertBefore, placeholderWidth, onTabPointerDown } = useTabDrag(tabStrip)

/** Keep the active tab visible in the strip (reload resets scrollLeft,
 *  a newly opened tab lands beyond the right edge). */
watch(
  () => workspace.activeTabId,
  (id) => {
    if (!id) return
    void nextTick(() => {
      tabStrip.value
        ?.querySelector(`[data-tab-id="${id}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  },
  { immediate: true },
)

/** Vertical wheel scrolls the overflowing strip horizontally; trackpad
 *  deltaX keeps its native horizontal scroll. */
function onTabStripWheel(event: WheelEvent): void {
  const strip = tabStrip.value
  if (!strip || strip.scrollWidth <= strip.clientWidth) return
  if (event.deltaX !== 0) return
  event.preventDefault()
  const delta =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
  strip.scrollLeft += delta
}
</script>

<template>
  <div class="flex h-full w-full min-h-0 min-w-0 flex-col">
    <!-- tab strip -->
    <div
      v-if="workspace.tabs.length > 0"
      ref="tabStrip"
      class="scrollbar-none relative flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-muted/40 px-1"
      @wheel="onTabStripWheel"
    >
      <button
        v-for="(tab, index) in workspace.tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        class="group relative flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-2 py-1 font-mono text-[11px]"
        :class="[
          tab.id === workspace.activeTabId
            ? 'border-border bg-card text-foreground shadow-1'
            : 'border-transparent text-muted-foreground hover:bg-accent/50',
          tab.id === draggingTabId ? 'opacity-80 shadow-2 ring-1 ring-primary/50' : '',
        ]"
        :style="
          draggingTabId && tab.id !== draggingTabId
            ? { order: index >= insertBefore ? index + 1 : index }
            : undefined
        "
        @pointerdown="onTabPointerDown($event, tab.id)"
        @click="workspace.activateTab(tab.id)"
      >
        <span v-if="tab.id === workspace.activeTabId" class="absolute inset-x-1 top-0 h-0.5 rounded-full bg-primary" />
        {{ tab.schema }}.{{ tab.table }}
        <span
          data-tab-close
          class="rounded p-0.5 opacity-0 hover:bg-accent group-hover:opacity-100"
          @click.stop="workspace.closeTab(tab.id)"
        >
          <X class="size-2.5" />
        </span>
      </button>
      <!-- drop-slot placeholder: participates in the flex layout so
           siblings reflow around it and can never overlap -->
      <div
        v-if="draggingTabId"
        class="h-6 shrink-0 self-center rounded-sm border border-dashed border-primary/50 bg-primary/5"
        :style="{ order: insertBefore, width: placeholderWidth + 'px' }"
      />
    </div>

    <!-- pane content (single pane v1). KeepAlive caches each tab's state
         (result, filters, widths, scroll) — switching is instant; fresh
         data comes from the tab's explicit refresh action. -->
    <div class="flex min-h-0 min-w-0 flex-1">
      <KeepAlive :max="10">
        <TableTab v-if="workspace.activeTab" :tab="workspace.activeTab" :key="workspace.activeTab.id" />
      </KeepAlive>
      <div v-if="!workspace.activeTab" class="flex flex-1 items-center justify-center">
        <p class="text-sm text-muted-foreground">{{ t('workspace.empty') }}</p>
      </div>
    </div>
  </div>
</template>
