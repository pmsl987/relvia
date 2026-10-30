<script setup lang="ts">
/**
 * One open table: loads metadata + the first page, renders the filter
 * bar, data grid and pagination footer.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleStop, Loader2, RotateCw, Table2, TriangleAlert } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import DataTable from '@/components/data/DataTable.vue'
import { RpcError } from '@/api/rpc'
import {
  fetchColumns,
  type ColumnMeta,
} from '@/features/schema-tree/schemaTree'
import { rpcErrorMessage } from '@/lib/errors'
import { useWorkspaceStore, type TableTab as TableTabInfo } from '@/stores/workspace'
import { useRelationsStore, type ColumnEndpoint } from '@/stores/relations'
import FilterBar from './FilterBar.vue'
import CellPreview from './CellPreview.vue'
import FKCellDialog from './FKCellDialog.vue'
import { toSqlLiteral } from './whereParser'
import { cancelQuery, executeQuery, type QueryResult } from './tableQuery'

const props = defineProps<{ tab: TableTabInfo }>()

const { t } = useI18n()

const PAGE_SIZE = 100

const columnsMeta = ref<ColumnMeta[]>([])
const result = ref<QueryResult | null>(null)
const loading = ref(false)
const error = ref('')
const whereText = ref('')
const orderTerms = ref<{ column: string; dir: 'asc' | 'desc' }[]>([])

/** Commit the WHERE text and re-run from the first page. */
function onFilterRun(text: string): void {
  whereText.value = text
  void load(0)
}

/** Focused-cell projection feeding the bottom preview panel. */
const previewCell = ref<{ column: string; type: string; value: unknown } | null>(
  null,
)

const primaryKey = ref<string | undefined>(undefined)

const workspace = useWorkspaceStore()
const relationsStore = useRelationsStore()

const isSelf = (endpoint: ColumnEndpoint): boolean =>
  endpoint.connectionId === props.tab.connectionId &&
  endpoint.schema === props.tab.schema &&
  endpoint.table === props.tab.table

/** Columns of this table that are relation endpoints (FK-style cells). */
const fkColumns = computed(() => {
  const names = new Set<string>()
  for (const pair of relationsStore.columnPairs) {
    if (isSelf(pair.left)) names.add(pair.left.column)
    if (isSelf(pair.right)) names.add(pair.right.column)
  }
  return [...names]
})

// Endpoint jump menu (prototype pk-relation-menu, generalized): lists
// the tables reachable from the right-clicked column; clicking opens
// the target tab filtered to the clicked value.
interface JumpTarget {
  label: string
  connectionId: string
  schema: string
  table: string
  column: string
  value: string
}
const jumpMenu = ref<{ targets: JumpTarget[]; x: number; y: number } | null>(null)
/** The relation cell whose target table is previewed in the dialog. */
const fkDialog = ref<JumpTarget | null>(null)

function onEndpointMenu(payload: { column: string; value: unknown; event: MouseEvent }): void {
  // A NULL cell has no relation to follow — the menu would mislead.
  if (payload.value === null || payload.value === undefined) return
  const targets: JumpTarget[] = []
  for (const pair of relationsStore.columnPairs) {
    const mine = isSelf(pair.left) ? pair.left : isSelf(pair.right) ? pair.right : null
    if (!mine || mine.column !== payload.column) continue
    const other = mine === pair.left ? pair.right : pair.left
    const label = `${other.table}.${other.column}`
    if (!targets.some((target) => target.label === label)) {
      const cell = payload.value
      targets.push({
        label,
        connectionId: other.connectionId,
        schema: other.schema,
        table: other.table,
        column: other.column,
        value: cell === null || cell === undefined ? '' : String(cell),
      })
    }
  }
  if (targets.length === 0) return
  jumpMenu.value = { targets, x: payload.event.clientX, y: payload.event.clientY }
}

// Jump injection: replace this tab's WHERE text (the bar is controlled —
// writing the state IS the whole mechanism, no race).
watch(
  () => workspace.tabFilters[props.tab.id],
  (injected) => {
    if (!injected) return
    workspace.clearTabFilter(props.tab.id)
    whereText.value = injected
    void load(0)
  },
  { immediate: true },
)

function jumpTo(target: JumpTarget): void {
  jumpMenu.value = null
  // The jump filters the target so the matching row is guaranteed to be
  // in the result. The WHERE bar renders the condition — visible and
  // editable.
  if (target.value !== '') {
    workspace.setTabFilter(
      `${target.connectionId}:${target.schema}.${target.table}`,
      `${target.column} = ${toSqlLiteral(target.value)}`,
    )
  }
  workspace.openTable(target.connectionId, target.schema, target.table)
}

/** Menu pick previews the target in the dialog (the quick path); the
 *  full-tab jump lives inside the dialog. */
function openDialog(target: JumpTarget): void {
  jumpMenu.value = null
  fkDialog.value = target
}

function fkDialogOpenInTab(): void {
  const target = fkDialog.value
  if (!target) return
  fkDialog.value = null
  jumpTo(target)
}

// In-flight query tracking: the id lets the stop button abort the exact
// query (query.cancel), the elapsed clock tells the user it is worth
// stopping.
const queryId = ref('')
const cancelRequested = ref(false)
const cancelled = ref(false)
const elapsedMs = ref(0)
let timerId: number | undefined

function startElapsed(): void {
  stopElapsed() // a superseded load leaves the old interval running
  elapsedMs.value = 0
  const startedAt = performance.now()
  timerId = window.setInterval(() => {
    elapsedMs.value = performance.now() - startedAt
  }, 100)
}

function stopElapsed(): void {
  if (timerId !== undefined) window.clearInterval(timerId)
  timerId = undefined
}

onBeforeUnmount(stopElapsed)

async function cancelLoad(): Promise<void> {
  if (!queryId.value || cancelRequested.value) return
  cancelRequested.value = true
  // Best effort: the exec call itself resolves the UI either way.
  await cancelQuery(queryId.value).catch(() => {})
}

async function load(pageOffset = 0): Promise<void> {
  // runId guards the state against out-of-order completion: a slow load
  // superseded by a newer one must not write results, errors, or tear
  // down the loading state the newer load owns.
  const runId = crypto.randomUUID()
  loading.value = true
  error.value = ''
  cancelled.value = false
  cancelRequested.value = false
  queryId.value = runId
  startElapsed()
  try {
    const data = await executeQuery({
      conn_id: props.tab.connectionId,
      schema: props.tab.schema,
      table: props.tab.table,
      where: whereText.value,
      order: orderTerms.value.length > 0 ? orderTerms.value : undefined,
      page: { offset: pageOffset, limit: PAGE_SIZE },
      include_total: pageOffset === 0,
      query_id: runId,
    })
    if (queryId.value !== runId) return
    result.value = data
  } catch (e) {
    if (queryId.value !== runId) return
    // User-initiated abort is not a failure — a quiet state, not the
    // red error panel.
    if (cancelRequested.value) {
      cancelled.value = true
    } else {
      error.value = e instanceof RpcError ? rpcErrorMessage(e) : String(e)
    }
    // Clear the stale page: keeping old rows/stats while the query failed
    // reads as "current data" — everything must agree that there is none.
    result.value = null
  } finally {
    if (queryId.value === runId) {
      stopElapsed()
      queryId.value = ''
      loading.value = false
    }
  }
}



/** Re-run the current query, keeping the page position (cached tabs have
 *  no implicit refresh — this is the explicit one). */
function refresh(): void {
  void load(result.value?.page.offset ?? 0)
}

// Header sort: the industry-standard three-state cycle (asc → desc →
// natural), one column at a time; every toggle re-runs from page 0.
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
  void load(0)
}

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
  await load(0)
})

function nextPage(): void {
  if (result.value) void load(result.value.page.offset + PAGE_SIZE)
}

function prevPage(): void {
  if (result.value) void load(Math.max(0, result.value.page.offset - PAGE_SIZE))
}

function hasPrev(): boolean {
  return !!result.value && result.value.page.offset > 0
}

function copySql(): void {
  const sql = result.value?.sql
  if (!sql) return
  navigator.clipboard?.writeText(sql).catch(() => legacyCopy(sql))
}

/** execCommand fallback for webviews without the async clipboard API. */
function legacyCopy(text: string): void {
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}

function hasNext(): boolean {
  if (!result.value) return false
  if (result.value.total !== undefined) {
    return result.value.page.offset + PAGE_SIZE < result.value.total
  }
  return result.value.rows.length === PAGE_SIZE
}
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
        @endpoint-menu="onEndpointMenu"
        @cell-focus="previewCell = $event"
        @sort-toggle="onSortToggle"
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

    <!-- pagination footer: stats + SQL, only with data -->
    <div
      v-if="result"
      class="flex h-7 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-[10px] text-muted-foreground"
    >
      <span
        v-if="result.sql"
        class="min-w-0 flex-1 cursor-pointer truncate font-mono text-muted-foreground"
        :title="result.sql"
        @click="copySql"
      >
        {{ result.sql }}
      </span>
      <div v-if="result" class="flex shrink-0 items-center gap-3">
        <span class="shrink-0">
          {{ t('workspace.rows', { count: result.rows.length }) }}
          <template v-if="result.total !== undefined">
            · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
          </template>
          · {{ result.elapsed_ms }}ms
        </span>
        <div class="flex items-center gap-1">
        <UiButton variant="ghost" size="sm" :title="t('workspace.refresh')" @click="refresh">
          <RotateCw class="size-3" :class="loading ? 'animate-spin' : ''" />
        </UiButton>
        <UiButton variant="ghost" size="sm" :disabled="!hasPrev() || loading" @click="prevPage">‹</UiButton>
        <span>{{ result.page.offset + 1 }}–{{ result.page.offset + result.rows.length }}</span>
        <UiButton variant="ghost" size="sm" :disabled="!hasNext() || loading" @click="nextPage">›</UiButton>
        </div>
      </div>
    </div>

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
      <div
        v-if="jumpMenu"
        class="fixed inset-0 z-40"
        @click="jumpMenu = null"
        @contextmenu.prevent="jumpMenu = null"
      />
      <div
        v-if="jumpMenu"
        class="fixed z-50 rounded-md border border-border bg-card p-0.5 text-[11px] shadow-2"
        :style="{ left: `${jumpMenu.x}px`, top: `${jumpMenu.y}px` }"
      >
        <button
          v-for="target in jumpMenu.targets"
          :key="target.label"
          class="flex w-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 font-mono hover:bg-accent"
          @click="openDialog(target)"
        >
          <Table2 class="size-3 text-primary" />
          {{ target.label }}
        </button>
      </div>
    </Teleport>

    <!-- relation cell preview: target table filtered to the cell value -->
    <FKCellDialog
      v-if="fkDialog"
      :connection-id="fkDialog.connectionId"
      :schema="fkDialog.schema"
      :table="fkDialog.table"
      :column="fkDialog.column"
      :value="fkDialog.value"
      :open-in-tab="fkDialogOpenInTab"
      @close="fkDialog = null"
    />
  </div>
</template>
