<script setup lang="ts">
/**
 * One open table: assembles the filter bar, data grid, cell preview,
 * pagination footer and the endpoint-jump plumbing around the query
 * lifecycle (useTableQuery) — this component is the composition layer,
 * the pieces own their logic.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleStop, Loader2, RotateCw, Table2, TriangleAlert } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import DataTable from '@/components/data/DataTable.vue'
import { fetchColumns, type ColumnMeta } from '@/features/schema-tree/schemaTree'
import { useWorkspaceStore, type TableTab as TableTabInfo } from '@/stores/workspace'
import FilterBar from './FilterBar.vue'
import CellPreview from './CellPreview.vue'
import FKCellDialog from './FKCellDialog.vue'
import TableFooter from './TableFooter.vue'
import { useEndpointJump } from './useEndpointJump'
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

/** Focused-cell projection feeding the bottom preview panel. */
const previewCell = ref<{ column: string; type: string; value: unknown } | null>(null)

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
  <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <!-- filter bar -->
    <div class="shrink-0 border-b border-border">
      <FilterBar
        :text="whereText"
        :columns="columnsMeta"
        :relation-columns="fkColumns"
        @run="onFilterRun"
      />
    </div>

    <div class="flex min-h-0 flex-1 flex-col">
      <DataTable
        v-if="result"
        :columns="result.columns"
        :rows="result.rows"
        :primary-key="primaryKey"
        :fk-columns="fkColumns"
        :sort="sort"
        :data-epoch="pageEpoch"
        @endpoint-menu="onCellMenu"
        @cell-focus="previewCell = $event"
        @sort-toggle="onSortToggle"
        @load-more="loadMore"
      />
      <!-- user aborted: quiet state, not the red error panel -->
      <div v-else-if="cancelled" class="flex flex-1 flex-col items-center justify-center gap-1">
        <span class="text-xs text-muted-foreground">{{ t('workspace.cancelled') }}</span>
        <UiButton variant="ghost" size="sm" :title="t('workspace.retry')" @click="refresh">
          <RotateCw class="size-3" />
          <span>{{ t('workspace.retry') }}</span>
        </UiButton>
      </div>
      <!-- query failed: the grid's "why is there no content" state -->
      <div v-else-if="error" class="flex flex-1 items-center justify-center p-6">
        <div class="flex max-w-lg flex-col items-center gap-2 text-center">
          <TriangleAlert class="size-5 text-error" />
          <p class="select-text break-words font-mono text-xs text-error">{{ error }}</p>
          <UiButton variant="ghost" size="sm" :title="t('workspace.retry')" @click="refresh">
            <RotateCw class="size-3" />
            <span>{{ t('workspace.retry') }}</span>
          </UiButton>
        </div>
      </div>
    </div>

    <!-- focused-cell value preview: long TEXT/JSON readable in full -->
    <CellPreview v-if="result" :cell="previewCell" />

    <!-- status footer: stats + SQL, only with data -->
    <TableFooter
      v-if="result"
      :result="result"
      :loading="loading"
      :appending="appending"
      @refresh="refresh"
    />

    <!-- busy overlay: covers the whole tab (filter bar included — no
         re-running mid-query), not just the grid — any long task in this
         tab can raise it -->
    <UiOverlay v-if="loading">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">
        {{ t('workspace.loading') }} · {{ (elapsedMs / 1000).toFixed(1) }}s
      </span>
      <button
        class="ml-3 flex h-6 cursor-pointer items-center gap-1 rounded-sm border border-border px-2 text-xs text-muted-foreground hover:border-error/50 hover:bg-error/10 hover:text-error"
        @click="cancelLoad"
      >
        <CircleStop class="size-3" />
        <span>{{ t('workspace.stop') }}</span>
      </button>
    </UiOverlay>

    <!-- endpoint jump menu (right-clicked relation cell) -->
    <Teleport to="body">
      <div v-if="menu" class="fixed inset-0 z-40" @click="closeMenu" @contextmenu.prevent="closeMenu" />
      <div
        v-if="menu"
        class="fixed z-50 rounded-md border border-border bg-card p-0.5 text-2xs shadow-2"
        :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
      >
        <button
          v-for="target in menu.targets"
          :key="target.label"
          class="mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 font-mono hover:bg-accent"
          @click="openDialog(target)"
        >
          <Table2 class="size-3 text-primary" />
          {{ target.label }}
        </button>
      </div>
    </Teleport>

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
