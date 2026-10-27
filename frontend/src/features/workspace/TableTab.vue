<script setup lang="ts">
/**
 * One open table: loads metadata + the first page, renders the filter
 * bar, data grid and pagination footer.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight, CircleStop, Loader2, RotateCw, TriangleAlert } from 'lucide-vue-next'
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

const primaryKey = ref<string | undefined>(undefined)

const workspace = useWorkspaceStore()
const relationsStore = useRelationsStore()

const isSelf = (endpoint: ColumnEndpoint): boolean =>
  endpoint.connectionId === props.tab.connectionId &&
  endpoint.schema === props.tab.schema &&
  endpoint.table === props.tab.table

/** The clicked row becomes the selection source; clicking it again
 *  clears the selection. */
function onRowClick(row: unknown[], index: number): void {
  const selection = workspace.rowSelection
  if (
    selection &&
    selection.connId === props.tab.connectionId &&
    selection.schema === props.tab.schema &&
    selection.table === props.tab.table &&
    selection.rowIndex === index
  ) {
    workspace.clearRowSelection()
    return
  }
  const values: Record<string, string> = {}
  if (result.value) {
    result.value.columns.forEach((column, columnIndex) => {
      const cell = row[columnIndex]
      values[column.name] = cell === null || cell === undefined ? '' : String(cell)
    })
  }
  workspace.setRowSelection({
    connId: props.tab.connectionId,
    schema: props.tab.schema,
    table: props.tab.table,
    rowIndex: index,
    values,
  })
}

/** Rows in THIS table whose edge-column value matches the selection
 *  source's value — the cross-table highlight. */
const matchedRowIndexes = computed(() => {
  const selection = workspace.rowSelection
  const res = result.value
  if (!selection || !res) return []
  if (
    selection.connId === props.tab.connectionId &&
    selection.schema === props.tab.schema &&
    selection.table === props.tab.table
  ) {
    return [] // the source tab shows its own selected row instead
  }

  const matches = new Set<number>()
  for (const pair of relationsStore.columnPairs) {
    // One endpoint is this table; the other must be the selection's.
    const mine = isSelf(pair.right) ? pair.right : isSelf(pair.left) ? pair.left : null
    if (!mine) continue
    const source = mine === pair.left ? pair.right : pair.left
    if (
      source.connectionId !== selection.connId ||
      source.schema !== selection.schema ||
      source.table !== selection.table
    ) {
      continue
    }
    const expected = selection.values[source.column]
    if (expected === undefined) continue
    const columnIndex = res.columns.findIndex((column) => column.name === mine.column)
    if (columnIndex < 0) continue
    res.rows.forEach((row, rowIndex) => {
      const cell = row[columnIndex]
      if (cell !== null && cell !== undefined && String(cell) === expected) {
        matches.add(rowIndex)
      }
    })
  }
  return [...matches]
})

/** Columns of this table that are relation endpoints (FK-style cells). */
const fkColumns = computed(() => {
  const names = new Set<string>()
  for (const pair of relationsStore.columnPairs) {
    if (isSelf(pair.left)) names.add(pair.left.column)
    if (isSelf(pair.right)) names.add(pair.right.column)
  }
  return [...names]
})

// Endpoint jump menu (prototype pk-relation-menu, generalized): lists the
// tables reachable from the right-clicked column; clicking opens the
// target tab and makes the clicked row the selection source, so the
// target's matching rows highlight (and auto-scroll into view).
interface JumpTarget {
  label: string
  connectionId: string
  schema: string
  table: string
  column: string
  value: string
}
const jumpMenu = ref<{ targets: JumpTarget[]; values: Record<string, string>; rowIndex: number; x: number; y: number } | null>(
  null,
)

function onEndpointMenu(payload: {
  column: string
  value: unknown
  rowIndex: number
  event: MouseEvent
}): void {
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
  const values: Record<string, string> = {}
  if (result.value) {
    const row = result.value.rows[payload.rowIndex] ?? []
    result.value.columns.forEach((column, columnIndex) => {
      const cell = row[columnIndex]
      values[column.name] = cell === null || cell === undefined ? '' : String(cell)
    })
  }
  jumpMenu.value = { targets, values, rowIndex: payload.rowIndex, x: payload.event.clientX, y: payload.event.clientY }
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
  const menu = jumpMenu.value
  jumpMenu.value = null
  if (!menu) return
  workspace.setRowSelection({
    connId: props.tab.connectionId,
    schema: props.tab.schema,
    table: props.tab.table,
    rowIndex: menu.rowIndex,
    values: menu.values,
  })
  // The jump filters the target so the matching row is guaranteed to be
  // in the result (value-match highlighting only sees the loaded page).
  // The WHERE bar renders the condition — visible and editable.
  if (target.value !== '') {
    workspace.setTabFilter(
      `${target.connectionId}:${target.schema}.${target.table}`,
      `${target.column} = ${toSqlLiteral(target.value)}`,
    )
  }
  workspace.openTable(target.connectionId, target.schema, target.table)
}

/** The selection row, when it lives in this tab. */
const selectedRowIndex = computed(() => {
  const selection = workspace.rowSelection
  if (
    !selection ||
    selection.connId !== props.tab.connectionId ||
    selection.schema !== props.tab.schema ||
    selection.table !== props.tab.table
  ) {
    return null
  }
  return selection.rowIndex < (result.value?.rows.length ?? 0) ? selection.rowIndex : null
})

// In-flight query tracking: the id lets the stop button abort the exact
// query (query.cancel), the elapsed clock tells the user it is worth
// stopping.
const queryId = ref('')
const cancelRequested = ref(false)
const cancelled = ref(false)
const elapsedMs = ref(0)
let timerId: number | undefined

function startElapsed(): void {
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
  loading.value = true
  error.value = ''
  cancelled.value = false
  cancelRequested.value = false
  queryId.value = crypto.randomUUID()
  startElapsed()
  try {
    result.value = await executeQuery({
      conn_id: props.tab.connectionId,
      schema: props.tab.schema,
      table: props.tab.table,
      where: whereText.value,
      order: orderTerms.value.length > 0 ? orderTerms.value : undefined,
      page: { offset: pageOffset, limit: PAGE_SIZE },
      include_total: pageOffset === 0,
      query_id: queryId.value,
    })
  } catch (e) {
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
    stopElapsed()
    queryId.value = ''
    loading.value = false
  }
}



/** Re-run the current query, keeping the page position (cached tabs have
 *  no implicit refresh — this is the explicit one). */
function refresh(): void {
  void load(result.value?.page.offset ?? 0)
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
        :matched-row-indexes="matchedRowIndexes"
        :selected-row-index="selectedRowIndex"
        @row-click="onRowClick"
        @endpoint-menu="onEndpointMenu"
      />
      <!-- user aborted: quiet state, not the red error panel -->
      <div v-else-if="cancelled" class="flex flex-1 items-center justify-center">
        <span class="text-xs text-muted-foreground">{{ t('workspace.cancelled') }}</span>
      </div>
      <!-- query failed: the grid's "why is there no content" state -->
      <div v-else-if="error" class="flex flex-1 items-center justify-center p-6">
        <div class="flex max-w-lg flex-col items-center gap-2 text-center">
          <TriangleAlert class="size-5 text-error" />
          <p class="select-text break-words font-mono text-xs text-error">{{ error }}</p>
        </div>
      </div>
    </div>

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
          @click="jumpTo(target)"
        >
          <ArrowUpRight class="size-3 text-primary" />
          {{ target.label }}
        </button>
      </div>
    </Teleport>
  </div>
</template>
