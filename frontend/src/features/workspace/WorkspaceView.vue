<script setup lang="ts">
/**
 * The main workspace: tab strip over pane content. v1 renders one pane;
 * the pane-tree layout (D14) grows from here.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Network, SquareCode, X } from 'lucide-vue-next'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import { copyText } from '@/lib/clipboard'
import TableTab from './TableTab.vue'
import QueryTab from './QueryTab.vue'
import RelationsView from '@/features/relations/RelationsView.vue'
import { useTabDrag } from './useTabDrag'
import { useWorkspaceStore, type WorkspaceTab } from '@/stores/workspace'

const { t } = useI18n()
const workspace = useWorkspaceStore()

const activeTableTab = computed(() => {
  const tab = workspace.activeTab
  return tab?.kind === 'table' ? tab : undefined
})
const activeQueryTab = computed(() => {
  const tab = workspace.activeTab
  return tab?.kind === 'query' ? tab : undefined
})
const activeCanvasTab = computed(() => {
  const tab = workspace.activeTab
  return tab?.kind === 'canvas' ? tab : undefined
})

function tabTitle(tab: WorkspaceTab): string {
  if (tab.kind === 'table') return `${tab.schema}.${tab.table}`
  if (tab.kind === 'canvas') return t('relations.title')
  return `${t('workspace.queryTab')} ${tab.sequence}`
}

/** Ctrl+T opens a query tab on the active tab's context; the canvas
 *  carries none, so it falls back to the newest contextful tab (the
 *  tree's context menu covers the no-tab case). Ctrl+Tab cycles tabs,
 *  Shift reverses. */
function onKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey)) return
  if (event.key === 'Tab') {
    const ids = workspace.tabs.map((tab) => tab.id)
    if (ids.length < 2) return
    event.preventDefault()
    const current = ids.indexOf(workspace.activeTabId)
    const step = event.shiftKey ? -1 : 1
    workspace.activateTab(ids[(current + step + ids.length) % ids.length])
    return
  }
  if (event.key.toLowerCase() !== 't') return
  const context = workspace.latestContextTab
  if (!context) return
  event.preventDefault()
  workspace.openQuery(context.connectionId, context.schema)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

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

/** KeepAlive has no per-key eviction — a closed tab's instance (rows,
 *  query history, scroll) would linger in the cache until LRU pushed it
 *  out. Bumping the key on close frees the whole cache; opening tabs
 *  leaves it alone (nothing to evict). Surviving tabs remount (and
 *  refetch) once per close, which the low frequency of closing makes
 *  cheap. The cap tracks the open set so no live tab is ever the one
 *  being evicted. */
const cacheKey = computed(() => workspace.closeCount)
const cacheMax = computed(() => Math.max(1, workspace.tabs.length))

// --- tab context menu: desktop conventions (close variants + copy
// name); middle-click closes directly, no menu. ---
const tabMenu = ref<{ x: number; y: number; tabId: string } | null>(null)

const menuTab = computed(() =>
  tabMenu.value === null
    ? undefined
    : workspace.tabs.find((tab) => tab.id === tabMenu.value?.tabId),
)

function onTabContext(tabId: string, event: MouseEvent): void {
  tabMenu.value = { x: event.clientX, y: event.clientY, tabId }
}

function onTabAuxClick(event: MouseEvent, tabId: string): void {
  if (event.button === 1) workspace.closeTab(tabId)
}

function closeOthers(id: string): void {
  workspace.closeTabs(workspace.tabs.filter((tab) => tab.id !== id).map((tab) => tab.id))
}

function closeRight(id: string): void {
  const index = workspace.tabs.findIndex((tab) => tab.id === id)
  workspace.closeTabs(workspace.tabs.slice(index + 1).map((tab) => tab.id))
}

function copyTabName(): void {
  const tab = menuTab.value
  if (!tab) return
  copyText(tab.kind === 'table' ? `${tab.schema}.${tab.table}` : tabTitle(tab))
}
</script>

<template>
  <div class="flex h-full w-full min-h-0 min-w-0 flex-col">
    <!-- tab strip -->
    <div
      v-if="workspace.tabs.length > 0"
      ref="tabStrip"
      class="scrollbar-none relative flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-muted/40 px-1"
      @wheel="onTabStripWheel"
    >
      <button
        v-for="(tab, index) in workspace.tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        class="group relative flex shrink-0 cursor-pointer items-center gap-1 rounded border px-2 py-1 font-mono text-2xs"
        :class="[
          tab.id === workspace.activeTabId
            ? 'border-border bg-card text-foreground shadow-1'
            : 'border-transparent text-muted-foreground hover:bg-foreground/5',
          tab.id === draggingTabId ? 'opacity-80 shadow-2 ring-1 ring-primary/50' : '',
          workspace.tabStatus[tab.id]?.busy ? 'tab-busy' : '',
        ]"
        :style="
          draggingTabId && tab.id !== draggingTabId
            ? { order: index >= insertBefore ? index + 1 : index }
            : undefined
        "
        @pointerdown="onTabPointerDown($event, tab.id)"
        @click="workspace.activateTab(tab.id)"
        @contextmenu.prevent="onTabContext(tab.id, $event)"
        @mousedown.middle.prevent
        @auxclick="onTabAuxClick($event, tab.id)"
      >
        <span v-if="tab.id === workspace.activeTabId" class="absolute inset-x-1 top-0 h-0.5 rounded-full bg-primary" />
        <SquareCode v-if="tab.kind === 'query'" class="size-2.5 shrink-0 text-primary" />
        <Network v-else-if="tab.kind === 'canvas'" class="size-2.5 shrink-0 text-primary" />
        {{ tabTitle(tab) }}
        <!-- dirty dot: staged edits live in this tab's buffer -->
        <span
          v-if="workspace.tabStatus[tab.id]?.pending"
          class="size-1.5 shrink-0 rounded-full bg-success"
        />
        <span
          data-tab-close
          class="rounded p-0.5 opacity-0 hover:bg-foreground/5 group-hover:opacity-100"
          @click.stop="workspace.closeTab(tab.id)"
        >
          <X class="size-2.5" />
        </span>
      </button>
      <!-- drop-slot placeholder: participates in the flex layout so
           siblings reflow around it and can never overlap -->
      <div
        v-if="draggingTabId"
        class="h-6 shrink-0 self-center rounded border border-dashed border-primary/50 bg-primary/5"
        :style="{ order: insertBefore, width: placeholderWidth + 'px' }"
      />
    </div>

    <!-- tab context menu -->
    <UiPopoverMenu
      :open="!!tabMenu"
      :x="tabMenu?.x ?? 0"
      :y="tabMenu?.y ?? 0"
      @close="tabMenu = null"
    >
      <template v-if="menuTab">
        <UiPopoverItem @click="workspace.closeTab(menuTab.id); tabMenu = null">
          {{ t('workspace.close') }}
        </UiPopoverItem>
        <UiPopoverItem
          v-if="workspace.tabs.length > 1"
          @click="closeOthers(menuTab.id); tabMenu = null"
        >
          {{ t('workspace.tabMenu.closeOthers') }}
        </UiPopoverItem>
        <UiPopoverItem
          v-if="workspace.tabs.indexOf(menuTab) < workspace.tabs.length - 1"
          @click="closeRight(menuTab.id); tabMenu = null"
        >
          {{ t('workspace.tabMenu.closeRight') }}
        </UiPopoverItem>
        <UiPopoverItem @click="copyTabName(); tabMenu = null">
          {{ t('workspace.tabMenu.copyName') }}
        </UiPopoverItem>
      </template>
    </UiPopoverMenu>

    <!-- pane content (single pane v1). KeepAlive caches each tab's state
         (result, filters, widths, scroll) — switching is instant; fresh
         data comes from the tab's explicit refresh action. -->
    <div class="flex min-h-0 min-w-0 flex-1">
      <KeepAlive :key="cacheKey" :max="cacheMax">
        <TableTab v-if="activeTableTab" :tab="activeTableTab" :key="activeTableTab.id" />
        <QueryTab v-else-if="activeQueryTab" :tab="activeQueryTab" :key="activeQueryTab.id" />
        <RelationsView v-else-if="activeCanvasTab" key="canvas" />
      </KeepAlive>
      <UiStatePanel
        v-if="!workspace.activeTab"
        :icon="SquareCode"
        :message="t('workspace.empty')"
        class="flex-1"
      />
    </div>
  </div>
</template>
