<script setup lang="ts">
/**
 * One open table: assembles the filter bar, data grid, cell preview,
 * pagination footer and the endpoint-jump plumbing around the query
 * lifecycle (useTableQuery) — this component is the composition layer,
 * the pieces own their logic.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleStop, Columns3, Download, Loader2, RotateCw, Table2, TriangleAlert } from 'lucide-vue-next'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import DataTable from '@/components/data/DataTable.vue'
import { fetchColumns, type ColumnMeta } from '@/features/schema-tree/schemaTree'
import { useWorkspaceStore, type TableTab as TableTabInfo } from '@/stores/workspace'
import FilterBar from './FilterBar.vue'
import FKCellDialog from './FKCellDialog.vue'
import TableFooter from './TableFooter.vue'
import { useEndpointJump } from './useEndpointJump'
import { showPlannedNotice } from '@/lib/plannedNotice'
import UiButton from '@/components/ui/UiButton.vue'
import { useTableQuery } from './useTableQuery'

const props = defineProps<{ tab: TableTabInfo }>()

const { t } = useI18n()
const workspace = useWorkspaceStore()

const columnsMeta = ref<ColumnMeta[]>([])
const primaryKey = ref<string | undefined>(undefined)
const whereText = ref('')
const orderTerms = ref<{ column: string; dir: 'asc' | 'desc' }[]>([])

const {
  result,
  loading,
  appending,
  error,
  cancelled,
  elapsedMs,
  pageEpoch,
  load,
  loadMore,
  cancelLoad,
  refresh,
} = useTableQuery(() => ({
  connectionId: props.tab.connectionId,
  schema: props.tab.schema,
  table: props.tab.table,
  where: whereText.value,
  order: orderTerms.value.length > 0 ? orderTerms.value : undefined,
  primaryKey: primaryKey.value,
}))

const { fkColumns, menu, closeMenu, onCellMenu, dialogTarget, openDialog, closeDialog, dialogOpenInTab } =
  useEndpointJump(() => props.tab)

/** Commit the WHERE text and re-run from the top. */
function onFilterRun(text: string): void {
  whereText.value = text
  load()
}

// A replacing load invalidates the focused-cell mirror in the bottom
// dock — the projected cell belongs to a result set about to disappear.
watch(loading, (busy) => {
  if (busy) workspace.previewCell = null
})

// Jump injection: another tab set this tab's filter — adopt it as the
// WHERE text and run (the bar is controlled, writing state is the
// whole mechanism).
watch(
  () => workspace.tabFilters[props.tab.id],
  (injected) => {
    if (!injected) return
    workspace.clearTabFilter(props.tab.id)
    whereText.value = injected
    load()
  },
  { immediate: true },
)

// Header sort: the industry-standard three-state cycle (asc → desc →
// natural), one column at a time; every toggle re-runs from the top.
const sort = computed(() => {
  const first = orderTerms.value[0]
  return first ? { column: first.column, dir: first.dir } : null
})

function onSortToggle(column: string): void {
  const current = orderTerms.value[0]
  if (!current || current.column !== column) {
    orderTerms.value = [{ column, dir: 'asc' }]
  } else if (current.dir === 'asc') {
    orderTerms.value = [{ column, dir: 'desc' }]
  } else {
    orderTerms.value = []
  }
  load()
}


// --- toolbar action group (placement grammar: panel-level actions
// live at the row's end — refresh, export, column visibility). ---
const exportMenu = ref<{ x: number; y: number } | null>(null)
const columnsMenu = ref<{ x: number; y: number } | null>(null)
const hiddenColumns = ref<Set<string>>(new Set())

function anchorBelow(event: MouseEvent, width: number): { x: number; y: number } {
  return { x: event.clientX - width, y: event.clientY + 10 }
}

function onExportClick(event: MouseEvent): void {
  exportMenu.value = exportMenu.value ? null : anchorBelow(event, 160)
}

function onColumnsClick(event: MouseEvent): void {
  columnsMenu.value = columnsMenu.value ? null : anchorBelow(event, 180)
}

function toggleColumn(name: string): void {
  const next = new Set(hiddenColumns.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  hiddenColumns.value = next
}

function showAllColumns(): void {
  hiddenColumns.value = new Set()
  columnsMenu.value = null
}

// --- cell context menu (shell): entries surface the planned notice
// until the actions land in the implementation phase. ---
const cellMenu = ref<{ x: number; y: number; column: string; value: unknown } | null>(null)

// TODO(phase-4): implement copy value / copy row as CSV / filter by
// this value / filter NULL — the menu actions are shells for now.
const cellMenuKeys = ['copyValue', 'copyRowCsv', 'filterByValue', 'filterNull'] as const

function onPlainCellMenu(payload: { x: number; y: number; column: string; value: unknown }): void {
  cellMenu.value = payload
}

// The bottom dock overlays the shell's lower edge. Query tabs honor it
// with their split clamp; this tab has no internal split, so the whole
// tab yields — rows and the footer stay clear of the dock band instead
// of hiding under it.
const dockInset = computed(() => (workspace.bottomOpen ? workspace.bottomHeight : 0))

onMounted(async () => {
  try {
    columnsMeta.value = await fetchColumns(
      props.tab.connectionId,
      props.tab.schema,
      props.tab.table,
    )
    primaryKey.value = columnsMeta.value.find((column) => column.is_primary)?.name
  } catch {
    // Column metadata is decorative (PK badge); the query result carries
    // the authoritative column list.
  }
  await load()
})
</script>

<template>
  <div
    class="relative flex min-h-0 min-w-0 flex-1 flex-col"
    :style="{ paddingBottom: dockInset + 'px' }"
  >
    <!-- toolbar row: filter input plus the panel-level action group -->
    <div class="flex shrink-0 items-center gap-1 border-b border-border pr-2">
      <FilterBar
        class="min-w-0 flex-1"
        :text="whereText"
        :columns="columnsMeta"
        :relation-columns="fkColumns"
        @run="onFilterRun"
      />
      <div class="flex shrink-0 items-center gap-0.5">
        <UiButton variant="ghost" size="sm" :title="t('workspace.refresh')" :disabled="loading" @click="refresh">
          <RotateCw class="size-3" :class="loading ? 'animate-spin' : ''" />
        </UiButton>
        <div>
          <UiButton variant="ghost" size="sm" :title="t('exportMenu.title')" @mousedown.stop @click="onExportClick">
            <Download class="size-3" />
          </UiButton>
          <UiPopoverMenu
            :open="!!exportMenu"
            :x="exportMenu?.x ?? 0"
            :y="exportMenu?.y ?? 0"
            @close="exportMenu = null"
          >
            <UiPopoverItem v-for="key in ['csvLoaded', 'csvAll', 'jsonLoaded', 'jsonAll']" :key="key" @click="showPlannedNotice(); exportMenu = null">
              {{ t(`exportMenu.${key}`) }}
            </UiPopoverItem>
          </UiPopoverMenu>
        </div>
        <div v-if="result">
          <UiButton variant="ghost" size="sm" :title="t('toolbar.columns')" @mousedown.stop @click="onColumnsClick">
            <Columns3 class="size-3" />
          </UiButton>
          <UiPopoverMenu
            :open="!!columnsMenu"
            :x="columnsMenu?.x ?? 0"
            :y="columnsMenu?.y ?? 0"
            @close="columnsMenu = null"
          >
            <UiPopoverItem v-for="column in result.columns" :key="column.name" @click="toggleColumn(column.name)">
              <span class="w-3 shrink-0 text-primary">{{ hiddenColumns.has(column.name) ? '' : '✓' }}</span>
              {{ column.name }}
            </UiPopoverItem>
            <UiPopoverItem @click="showAllColumns">{{ t('toolbar.showAll') }}</UiPopoverItem>
          </UiPopoverMenu>
        </div>
      </div>
    </div>

    <div class="flex min-h-0 flex-1 flex-col">
      <DataTable
        v-if="result"
        :columns="result.columns"
        :rows="result.rows"
        :primary-key="primaryKey"
        :fk-columns="fkColumns"
        :sort="sort"
        :hidden-columns="[...hiddenColumns]"
        :data-epoch="pageEpoch"
        @endpoint-menu="onCellMenu"
        @cell-menu="onPlainCellMenu"
        @cell-focus="workspace.previewCell = $event"
        @sort-toggle="onSortToggle"
        @load-more="loadMore"
      />
      <!-- user aborted: quiet state, not the red error panel -->
      <UiStatePanel
        v-else-if="cancelled"
        :message="t('workspace.cancelled')"
        :action-label="t('workspace.retry')"
        @action="refresh"
      />
      <!-- query failed: the grid's "why is there no content" state -->
      <UiStatePanel
        v-else-if="error"
        :icon="TriangleAlert"
        :message="error"
        tone="error"
        mono
        :action-label="t('workspace.retry')"
        @action="refresh"
      />
    </div>

    <!-- status footer: stats + SQL, only with data -->
    <TableFooter v-if="result" :result="result" :appending="appending" />

    <!-- busy overlay: covers the whole tab (filter bar included — no
         re-running mid-query), not just the grid — any long task in this
         tab can raise it -->
    <UiOverlay v-if="loading">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">
        {{ t('workspace.loading') }} · {{ (elapsedMs / 1000).toFixed(1) }}s
      </span>
      <button
        class="ml-3 flex h-6 cursor-pointer items-center gap-1 rounded border border-border px-2 text-xs text-muted-foreground hover:border-error/50 hover:bg-error/10 hover:text-error"
        @click="cancelLoad"
      >
        <CircleStop class="size-3" />
        <span>{{ t('workspace.stop') }}</span>
      </button>
    </UiOverlay>

    <!-- plain-cell context menu (shell — actions arrive in phase 4) -->
    <UiPopoverMenu
      :open="!!cellMenu"
      :x="cellMenu?.x ?? 0"
      :y="cellMenu?.y ?? 0"
      @close="cellMenu = null"
    >
      <UiPopoverItem v-for="key in cellMenuKeys" :key="key" mono @click="showPlannedNotice()">
        {{ t(`cellMenu.${key}`) }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- endpoint jump menu (right-clicked relation cell) -->
    <UiPopoverMenu :open="!!menu" :x="menu?.x ?? 0" :y="menu?.y ?? 0" @close="closeMenu">
      <UiPopoverItem v-for="target in menu?.targets ?? []" :key="target.label" mono @click="openDialog(target)">
        <Table2 class="size-3 text-primary" />
        {{ target.label }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- relation cell preview: target table filtered to the cell value -->
    <FKCellDialog
      v-if="dialogTarget"
      :connection-id="dialogTarget.connectionId"
      :schema="dialogTarget.schema"
      :table="dialogTarget.table"
      :column="dialogTarget.column"
      :value="dialogTarget.value"
      :open-in-tab="dialogOpenInTab"
      @close="closeDialog"
    />
  </div>
</template>
