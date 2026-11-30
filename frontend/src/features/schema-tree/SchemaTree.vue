<script setup lang="ts">
/**
 * The schema tree: connections as roots (desktop convention — Navicat
 * style), schemas and tables lazy-load per node. Table rows separate
 * their gestures: the chevron expands columns, a single click selects
 * (anchor for future row actions), a double-click opens the data view.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import {
  ChevronsDownUp,
  ChevronRight,
  Database,
  FileOutput,
  GitBranch,
  KeyRound,
  Loader2,
  Network,
  Pencil,
  PencilRuler,
  Plug,
  Plus,
  RefreshCw,
  Settings2,
  FileText,
  SquareCode,
  Table as TableIcon,
  Trash2,
} from 'lucide-vue-next'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import {
  deleteConnection,
  listConnections,
  testConnection,
  type ConnConfig,
} from '@/api/connection'
import { rpcErrorMessage } from '@/lib/errors'
import { showPlannedNotice } from '@/lib/plannedNotice'
import { exportFileName, type ExportFormat } from '@/lib/exportData'
import { useQueryLease } from '@/lib/queryLease'
import { exportFullSet } from '@/lib/exportRun'
import ExportDialog from '@/components/export/ExportDialog.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiSubmenuItem from '@/components/ui/UiSubmenuItem.vue'
import UiToast from '@/components/ui/UiToast.vue'
import { queryContextOf, tableContextOf, useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import { tableRefKey } from '@/lib/relationModel'
import { useErCardState } from '@/features/relations/erNodeData'
import {
  clearMetadataCache,
  fetchColumns,
  fetchForeignKeys,
  fetchSchemas,
  fetchTables,
  type ColumnMeta,
  type FK,
  type Schema,
  type TableMeta,
} from '@/api/metadata'
import { isSystemSchema, sortSchemas } from './schemaTree'

const emit = defineEmits<{
  'create-connection': []
  'edit-connection': [config: ConnConfig]
  'open-connections': []
  'open-relations': []
  'inspect-table': [target: { connectionId: string; schema: string; table: string }]
}>()

// Relations mode adapts row affordances: table rows become draggable
// onto the ER canvas and carry an on-canvas marker. Workspace behavior
// (select on click, open data on dblclick) is unchanged.
const props = defineProps<{ relationsMode?: boolean }>()

const { t } = useI18n()
const workspace = useWorkspaceStore()
const relationsStore = useRelationsStore()
// The tree's presence lease: its export streams renew while the tree
// lives, and the server reaps them when the tree unmounts.
const lease = useQueryLease()
const { connectedColumnSets, pinnedColumnSets } = useErCardState()

const connections = ref<ConnConfig[]>([])
const loadingConnections = ref(true)
const loadError = ref('')

/** Per-connection probe state; an absent entry means never probed.
 *  Schemas loaded = reachable ("online"), so the dot and the row-level
 *  status share one source of truth. */
interface ConnectionState {
  status: 'loading' | 'online' | 'error'
  message?: string
}
const connectionStates = ref<Record<string, ConnectionState>>({})

/** A per-node fetch failure announced as a toast — a transient
 *  operation result. Connection-level failures surface inline under
 *  the connection row instead (they persist until retried). */
const loadToast = ref('')

const expandedConnections = ref(new Set<string>())
const expandedSchemas = ref(new Set<string>())
const expandedTables = ref(new Set<string>())

const schemasByConnection = ref<Record<string, Schema[]>>({})
const tablesBySchema = ref<Record<string, TableMeta[]>>({})
const columnsByTable = ref<Record<string, ColumnMeta[]>>({})
const foreignKeysByTable = ref<Record<string, FK[]>>({})

/** Clicked table row — anchor for future row actions (context menu). */
const selectedTableKey = ref('')

/** The table open in the workspace (its data or its structure editor)
 *  follows the active tab. */
const activeTableKey = computed(() => {
  const context = tableContextOf(workspace.activeTab)
  return context ? tableKey(context.connectionId, context.schema, context.table) : ''
})

const treeScroll = ref<HTMLElement | null>(null)

function tableRowClass(key: string): string {
  if (key === activeTableKey.value) return 'bg-accent font-medium text-foreground'
  if (key === selectedTableKey.value) return 'bg-accent/60'
  return ''
}

/** Error detail for the row's hover title (empty unless failed). */
function connectionError(connectionId: string): string {
  const state = connectionStates.value[connectionId]
  return state?.status === 'error' ? (state.message ?? '') : ''
}

/** The icon color IS the status: brand = reachable, muted = never
 *  probed, error = failed (the spinner replaces it while loading). */
function driverIconState(connectionId: string): 'brand' | 'muted' | 'error' {
  const status = connectionStates.value[connectionId]?.status
  if (status === 'online') return 'brand'
  if (status === 'error') return 'error'
  return 'muted'
}

function connectionTitle(connection: ConnConfig): string {
  const base = `${connection.name} · ${connection.driver} · ${connection.host}:${connection.port}`
  const error = connectionError(connection.id)
  return error ? `${base} · ${error}` : base
}

/** Relations affordances apply to every connection (global canvas). */
function isRelationsScope(): boolean {
  return !!props.relationsMode
}

/** Drag a table onto the ER canvas (relations mode's add gesture), or a
 *  single column to pin it onto its card (working set). */
const TABLE_DRAG_MIME = 'application/x-kingfisher-table'
const COLUMN_DRAG_MIME = 'application/x-kingfisher-column'

function onDragStart(connectionId: string, schemaName: string, tableName: string, event: DragEvent): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(
    TABLE_DRAG_MIME,
    JSON.stringify({ connectionId, schema: schemaName, table: tableName }),
  )
  event.dataTransfer.effectAllowed = 'copy'
}

function onColumnDragStart(
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
  event: DragEvent,
): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(
    COLUMN_DRAG_MIME,
    JSON.stringify({ connectionId, schema: schemaName, table: tableName, column: columnName }),
  )
  event.dataTransfer.effectAllowed = 'copy'
}

function isTableShown(connectionId: string, schemaName: string, tableName: string): boolean {
  return (
    isRelationsScope() &&
    relationsStore.shownKeySet.has(
      tableRefKey({ connectionId, schema: schemaName, table: tableName }),
    )
  )
}

/** Working-set membership: pinned or a relation endpoint (PK columns and
 *  inspect-mode rows render on cards structurally — deliberately NOT
 *  marked; the dot answers "did I put this column in play?"). */
function isColumnInWorkingSet(connectionId: string, schemaName: string, tableName: string, columnName: string): boolean {
  if (!isTableShown(connectionId, schemaName, tableName)) return false
  const key = tableRefKey({ connectionId, schema: schemaName, table: tableName })
  return (
    pinnedColumnSets.value[key]?.has(columnName) === true ||
    connectedColumnSets.value[key]?.has(columnName) === true
  )
}

// Type-to-search (Navicat convention): when the tree is active, typed
// characters filter nodes; a transient indicator shows the query.
const query = ref('')
const searchActive = ref(false)

function onTreeKeydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    query.value = ''
    searchActive.value = false
    return
  }
  if (event.key === 'Backspace') {
    query.value = query.value.slice(0, -1)
    if (!query.value) searchActive.value = false
    return
  }
  if (event.key.length === 1) {
    event.preventDefault()
    query.value += event.key
    if (!searchActive.value) {
      searchActive.value = true
      void preloadSchemasForSearch()
    }
  }
}

/** Searching implies expanding: load schemas of every connection. A
 *  failure stays silent — the user never clicked that connection, so
 *  it keeps its unprobed tone and still matches by name. */
async function preloadSchemasForSearch(): Promise<void> {
  await Promise.all(
    connections.value
      .filter((connection) => !schemasByConnection.value[connection.id])
      .map(async (connection) => {
        expandedConnections.value.add(connection.id)
        const reachable = await ensureSchemas(connection.id)
        if (!reachable) delete connectionStates.value[connection.id]
      }),
  )
}

const visibleConnections = computed(() => connections.value)

function schemaKey(connectionId: string, schemaName: string): string {
  return `${connectionId}:${schemaName}`
}

function tableKey(connectionId: string, schemaName: string, tableName: string): string {
  return `${connectionId}:${schemaName}.${tableName}`
}

function visibleSchemasOf(connectionId: string): Schema[] {
  const schemas = schemasByConnection.value[connectionId] ?? []
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return schemas
  return schemas.filter(
    (schema) =>
      schema.name.toLowerCase().includes(keyword) ||
      (tablesBySchema.value[schemaKey(connectionId, schema.name)] ?? []).some((table) =>
        table.name.toLowerCase().includes(keyword),
      ),
  )
}

function visibleTablesOf(connectionId: string, schemaName: string): TableMeta[] {
  const tables = tablesBySchema.value[schemaKey(connectionId, schemaName)] ?? []
  const keyword = query.value.trim().toLowerCase()
  if (!keyword || schemaName.toLowerCase().includes(keyword)) return tables
  return tables.filter((table) => table.name.toLowerCase().includes(keyword))
}

/** FK edges indexed by table key. */
function foreignKeyOf(key: string, column: string): FK | undefined {
  return (foreignKeysByTable.value[key] ?? []).find((fk) => fk.column === column)
}

/** Reference target for the FK badge tooltip, e.g. "users.id". */
function fkReference(key: string, column: string): string {
  const fk = foreignKeyOf(key, column)
  return fk ? `${fk.ref_table}.${fk.ref_column}` : ''
}

async function loadConnections(): Promise<void> {
  loadingConnections.value = true
  loadError.value = ''
  clearMetadataCache()
  try {
    connections.value = await listConnections()
  } catch (error) {
    loadError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    loadingConnections.value = false
  }
}

// Hover prefetch (desktop-tool convention): dwelling on a table row for
// a moment warms the column/FK cache so expanding or opening is instant.
// The fetchers memoize and dedupe, so this shares one RPC with the later
// real call.
const HOVER_PREFETCH_MS = 200
let prefetchTimer = 0

function schedulePrefetch(connectionId: string, schemaName: string, tableName: string): void {
  clearTimeout(prefetchTimer)
  prefetchTimer = window.setTimeout(() => {
    void fetchColumns(connectionId, schemaName, tableName)
    void fetchForeignKeys(connectionId, schemaName, tableName)
  }, HOVER_PREFETCH_MS)
}

function cancelPrefetch(): void {
  clearTimeout(prefetchTimer)
}

onBeforeUnmount(cancelPrefetch)

/** Loaders behind the row toggles; each fetches only what is missing.
 *  Connection-level failures land in the connection's status tone;
 *  node-level ones announce through the toast. The banner (loadError)
 *  stays reserved for the connection list itself failing — the one
 *  case with no tree to show. Connections activate strictly on user
 *  gesture: nothing fetches schemas on its own (no startup restore,
 *  no background probe). */
async function ensureSchemas(connectionId: string): Promise<boolean> {
  if (schemasByConnection.value[connectionId]) return true
  connectionStates.value[connectionId] = { status: 'loading' }
  try {
    schemasByConnection.value[connectionId] = sortSchemas(await fetchSchemas(connectionId))
    connectionStates.value[connectionId] = { status: 'online' }
    return true
  } catch (error) {
    connectionStates.value[connectionId] = {
      status: 'error',
      message: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
    }
    return false
  }
}

async function ensureTables(connectionId: string, schemaName: string): Promise<boolean> {
  const key = schemaKey(connectionId, schemaName)
  if (tablesBySchema.value[key]) return true
  try {
    tablesBySchema.value[key] = await fetchTables(connectionId, schemaName)
    return true
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    return false
  }
}

async function ensureColumns(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<void> {
  const key = tableKey(connectionId, schemaName, tableName)
  if (columnsByTable.value[key]) return
  try {
    const [columns, foreignKeys] = await Promise.all([
      fetchColumns(connectionId, schemaName, tableName),
      fetchForeignKeys(connectionId, schemaName, tableName),
    ])
    columnsByTable.value[key] = columns
    foreignKeysByTable.value[key] = foreignKeys
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  }
}

/** First click toggles; the second click of a double-click is ignored,
 *  so the desktop "double-click to open" gesture does not toggle the
 *  row twice (expand then collapse). */
function onConnectionRowClick(event: MouseEvent, connection: ConnConfig): void {
  if (event.detail > 1) return
  void toggleConnection(connection)
}

function onSchemaRowClick(event: MouseEvent, connectionId: string, schemaName: string): void {
  if (event.detail > 1) return
  void toggleSchema(connectionId, schemaName)
}

async function toggleConnection(connection: ConnConfig): Promise<void> {
  const expanded = expandedConnections.value
  if (expanded.has(connection.id)) {
    expanded.delete(connection.id)
    return
  }
  expanded.add(connection.id)
  await ensureSchemas(connection.id)
}

async function toggleSchema(connectionId: string, schemaName: string): Promise<void> {
  const key = schemaKey(connectionId, schemaName)
  const expanded = expandedSchemas.value
  if (expanded.has(key)) {
    expanded.delete(key)
    return
  }
  expanded.add(key)
  await ensureTables(connectionId, schemaName)
}

async function toggleTable(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<void> {
  const key = tableKey(connectionId, schemaName, tableName)
  const expanded = expandedTables.value
  if (expanded.has(key)) {
    expanded.delete(key)
    return
  }
  expanded.add(key)
  await ensureColumns(connectionId, schemaName, tableName)
}

/** Reveal a table in the tree: expand the two lazy levels on the way
 *  (the loaders fetch only what is missing) and scroll the row into
 *  view. Reveal implies seeing it — an active type-to-search filter
 *  clears first, or the row may be filtered out of the render. */
async function revealTable(connectionId: string, schemaName: string, tableName: string): Promise<void> {
  query.value = ''
  searchActive.value = false
  expandedConnections.value.add(connectionId)
  if (!(await ensureSchemas(connectionId))) return
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  if (!(await ensureTables(connectionId, schemaName))) return
  await nextTick()
  treeScroll.value
    ?.querySelector(`[data-table-key="${tableKey(connectionId, schemaName, tableName)}"]`)
    ?.scrollIntoView({ block: 'center' })
}

/** Reveal a schema (a query tab carries no table): expand down to the
 *  schema level and scroll the schema row into view. */
async function revealSchema(connectionId: string, schemaName: string): Promise<void> {
  query.value = ''
  searchActive.value = false
  expandedConnections.value.add(connectionId)
  if (!(await ensureSchemas(connectionId))) return
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  await nextTick()
  treeScroll.value
    ?.querySelector(`[data-schema-key="${schemaKey(connectionId, schemaName)}"]`)
    ?.scrollIntoView({ block: 'center' })
}

defineExpose({ reloadConnections: loadConnections, revealTable })
onMounted(async () => {
  await loadConnections()
  // A reload restores the tab working set but not the tree's
  // expansion — walk the tree out to the active tab so its context is
  // visible where it lives.
  const tab = workspace.activeTab
  const tableContext = tableContextOf(tab)
  if (tableContext) {
    await revealTable(tableContext.connectionId, tableContext.schema, tableContext.table)
    return
  }
  const queryContext = queryContextOf(tab)
  if (queryContext) await revealSchema(queryContext.connectionId, queryContext.schema)
})

// --- context menus ---
const connectionMenu = ref<{ x: number; y: number; connection: ConnConfig } | null>(null)
const schemaMenu = ref<{ x: number; y: number; connectionId: string; schema: string } | null>(null)

function onConnectionContext(event: MouseEvent, connection: ConnConfig): void {
  connectionMenu.value = { x: event.clientX, y: event.clientY, connection }
}

function onSchemaContext(event: MouseEvent, connectionId: string, schemaName: string): void {
  schemaMenu.value = { x: event.clientX, y: event.clientY, connectionId, schema: schemaName }
}

function closeConnectionMenu(): void {
  connectionMenu.value = null
}

function connectionOfMenu(): ConnConfig | null {
  return connectionMenu.value?.connection ?? null
}

function newQueryFromConnectionMenu(): void {
  const connection = connectionOfMenu()
  if (connection) workspace.openQuery(connection.id, connection.database)
  closeConnectionMenu()
}

function newQueryFromSchemaMenu(): void {
  const menu = schemaMenu.value
  if (menu) workspace.openQuery(menu.connectionId, menu.schema)
  schemaMenu.value = null
}

function createConnectionFromMenu(): void {
  closeConnectionMenu()
  emit('create-connection')
}

function editConnectionFromMenu(): void {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (connection) emit('edit-connection', connection)
}

// Inline test outcome on the connection row (same pill vocabulary as
// the manager panel).
const connectionTests = ref<Record<string, { ok: boolean; text: string }>>({})

async function testConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  connectionTests.value[connection.id] = { ok: true, text: t('connections.testing') }
  try {
    const result = await testConnection(connection.id)
    connectionTests.value[connection.id] = {
      ok: true,
      text: t('connections.testOk', { ms: result.latency_ms }),
    }
  } catch (error) {
    connectionTests.value[connection.id] = {
      ok: false,
      text: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
    }
  }
}

/** Drop this connection's loaded data and re-fetch the schemas — the
 *  on-demand-dial counterpart of "disconnect / reconnect". */
async function refreshConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  const prefix = `${connection.id}:`
  delete schemasByConnection.value[connection.id]
  for (const key of Object.keys(tablesBySchema.value)) {
    if (key.startsWith(prefix)) delete tablesBySchema.value[key]
  }
  for (const key of Object.keys(columnsByTable.value)) {
    if (key.startsWith(prefix)) delete columnsByTable.value[key]
  }
  for (const key of Object.keys(foreignKeysByTable.value)) {
    if (key.startsWith(prefix)) delete foreignKeysByTable.value[key]
  }
  for (const key of [...expandedSchemas.value]) {
    if (key.startsWith(prefix)) expandedSchemas.value.delete(key)
  }
  for (const key of [...expandedTables.value]) {
    if (key.startsWith(prefix)) expandedTables.value.delete(key)
  }
  clearMetadataCache()
  await ensureSchemas(connection.id)
}

function collapseConnectionFromMenu(): void {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  expandedConnections.value.delete(connection.id)
}

// Deletion is cascading (relations, ER layouts) — confirm first.
const deletingConnection = ref<ConnConfig | null>(null)

function askDeleteConnection(): void {
  deletingConnection.value = connectionOfMenu()
  closeConnectionMenu()
}

async function confirmDeleteConnection(): Promise<void> {
  const target = deletingConnection.value
  deletingConnection.value = null
  if (!target) return
  try {
    await deleteConnection(target.id)
    await loadConnections()
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  }
}

// --- table context menu: open data / inspect (the dock) / copy name
// (planned actions surface the notice). ---
const tableMenu = ref<{
  x: number
  y: number
  connectionId: string
  schema: string
  table: string
} | null>(null)

function onTableContext(
  event: MouseEvent,
  connectionId: string,
  schemaName: string,
  tableName: string,
): void {
  tableMenu.value = { x: event.clientX, y: event.clientY, connectionId, schema: schemaName, table: tableName }
}

function openTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  workspace.openTable(menu.connectionId, menu.schema, menu.table)
  tableMenu.value = null
}

function designTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  workspace.openStructure(menu.connectionId, menu.schema, menu.table)
  tableMenu.value = null
}

function inspectTableFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  emit('inspect-table', {
    connectionId: menu.connectionId,
    schema: menu.schema,
    table: menu.table,
  })
  tableMenu.value = null
}

// --- table export (object level: the whole table, no filter). Quick
// items stream straight to a save-dialog path; the advanced entry
// opens the wizard. PK order keeps the stream on the keyset channel. ---
const tableExportWizard = ref<{ connectionId: string; schema: string; table: string } | null>(null)
const exportNotice = ref<{ message: string; tone: 'attention' | 'success' } | null>(null)

async function primaryKeyOrder(
  connectionId: string,
  schema: string,
  table: string,
): Promise<{ column: string; dir: 'asc' | 'desc' }[] | undefined> {
  try {
    const columns = await fetchColumns(connectionId, schema, table)
    const pk = columns.find((column) => column.is_primary)?.name
    return pk ? [{ column: pk, dir: 'asc' }] : undefined
  } catch {
    return undefined
  }
}

async function exportTable(format: ExportFormat): Promise<void> {
  const menu = tableMenu.value
  if (!menu) return
  tableMenu.value = null
  try {
    const order = await primaryKeyOrder(menu.connectionId, menu.schema, menu.table)
    const outcome = await exportFullSet(
      lease,
      {
        conn_id: menu.connectionId,
        schema: menu.schema,
        table: menu.table,
        order,
        filename: exportFileName(menu.schema, menu.table, format),
      },
      format,
    )
    if (outcome.kind === 'saved') {
      exportNotice.value = {
        message: t('exportMenu.done', { count: outcome.count, path: outcome.path }),
        tone: 'success',
      }
    }
  } catch (error) {
    exportNotice.value = {
      message: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
      tone: 'attention',
    }
  }
}
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- section header: connections title + relations / manage / add -->
    <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
      <span class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
        {{ t('schemaTree.sectionTitle') }}
      </span>
      <div class="flex items-center gap-0.5">
        <button
          class="cursor-pointer rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :title="t('relations.title')"
          @click="emit('open-relations')"
        >
          <Network class="size-3" />
        </button>
        <button
          class="cursor-pointer rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :title="t('connections.title')"
          @click="emit('open-connections')"
        >
          <Settings2 class="size-3" />
        </button>
        <button
          class="cursor-pointer rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :title="t('connections.new')"
          @click="emit('create-connection')"
        >
          <Plus class="size-3" />
        </button>
      </div>
    </div>

    <div
      ref="treeScroll"
      class="relative flex-1 overflow-auto p-1 text-2xs outline-none"
      tabindex="0"
      @keydown="onTreeKeydown"
    >
      <p v-if="loadingConnections" class="px-2 py-1 text-3xs text-muted-foreground">
        {{ t('schemaTree.loading') }}
      </p>
      <template v-else>
        <!-- The banner covers the one fatal case: the connection list
             itself failed, leaving no tree to show. Per-node fetch
             failures announce as toasts instead. -->
        <p v-if="loadError" class="px-2 py-1 text-3xs text-error-text">{{ loadError }}</p>
        <div v-if="connections.length === 0" class="px-2 py-2">
          <p class="text-3xs text-muted-foreground">{{ t('schemaTree.empty') }}</p>
          <button
            class="mt-1 cursor-pointer text-3xs text-primary hover:underline"
            @click="emit('create-connection')"
          >
            {{ t('connections.new') }}
          </button>
        </div>
        <div v-for="connection in visibleConnections" :key="connection.id">
          <!-- connection root: type icon in a status tone (spinner while
               loading) + name + readonly badge -->
          <div
            class="group flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
            :title="connectionTitle(connection)"
            @click="onConnectionRowClick($event, connection)"
            @contextmenu.prevent="onConnectionContext($event, connection)"
          >
            <ChevronRight
              class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
              :class="expandedConnections.has(connection.id) ? 'rotate-90' : ''"
            />
            <Loader2
              v-if="connectionStates[connection.id]?.status === 'loading'"
              class="size-3 shrink-0 animate-spin text-muted-foreground"
            />
            <UiDriverIcon
              v-else
              :driver="connection.driver"
              :state="driverIconState(connection.id)"
              class="size-4"
            />
            <span class="truncate font-medium">{{ connection.name }}</span>
            <span
              v-if="connection.readonly"
              class="shrink-0 rounded-full bg-warning/10 px-1.5 py-px text-4xs font-medium text-warning-text"
            >
              {{ t('connections.readonly') }}
            </span>
            <span
              v-if="connectionTests[connection.id]"
              class="shrink-0 rounded-full px-1.5 py-px text-4xs font-medium"
              :class="
                connectionTests[connection.id].ok
                  ? 'bg-success/10 text-success-text'
                  : 'bg-error/10 text-error-text'
              "
            >
              {{ connectionTests[connection.id].text }}
            </span>
          </div>

          <!-- schemas -->
          <div v-if="expandedConnections.has(connection.id)" class="ml-3">
            <div v-for="schema in visibleSchemasOf(connection.id)" :key="schema.name">
              <button
                class="group mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
                :data-schema-key="schemaKey(connection.id, schema.name)"
                @click="onSchemaRowClick($event, connection.id, schema.name)"
                @contextmenu.prevent="onSchemaContext($event, connection.id, schema.name)"
              >
                <ChevronRight
                  class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                  :class="
                    expandedSchemas.has(schemaKey(connection.id, schema.name)) ? 'rotate-90' : ''
                  "
                />
                <Database class="size-3 shrink-0 text-muted-foreground" />
                <span
                  class="truncate"
                  :class="isSystemSchema(schema.name) ? 'text-muted-foreground' : 'font-medium'"
                >
                  {{ schema.name }}
                </span>
                <!-- table count once fetched: passive — absent until the
                     schema has been expanded at least once -->
                <span
                  v-if="tablesBySchema[schemaKey(connection.id, schema.name)]"
                  class="ml-auto shrink-0 pr-1 text-4xs text-muted-foreground"
                >
                  {{ tablesBySchema[schemaKey(connection.id, schema.name)]?.length }}
                </span>
              </button>

              <!-- tables -->
              <div v-if="expandedSchemas.has(schemaKey(connection.id, schema.name))" class="ml-3">
                <div v-for="table in visibleTablesOf(connection.id, schema.name)" :key="table.name">
                  <button
                    class="group mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-left hover:bg-foreground/5"
                    :class="tableRowClass(tableKey(connection.id, schema.name, table.name))"
                    :data-table-key="tableKey(connection.id, schema.name, table.name)"
                    :draggable="isRelationsScope()"
                    @click="selectedTableKey = tableKey(connection.id, schema.name, table.name)"
                    @dblclick="workspace.openTable(connection.id, schema.name, table.name)"
                    @contextmenu.prevent="onTableContext($event, connection.id, schema.name, table.name)"
                    @dragstart="onDragStart(connection.id, schema.name, table.name, $event)"
                    @mouseenter="schedulePrefetch(connection.id, schema.name, table.name)"
                    @mouseleave="cancelPrefetch"
                  >
                    <!-- sole expansion trigger: keeps single-click free for
                         selection and double-click for opening data -->
                    <span
                      class="-ml-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
                      @click.stop="toggleTable(connection.id, schema.name, table.name)"
                    >
                      <ChevronRight
                        class="size-3 text-muted-foreground transition-transform group-hover:text-foreground"
                        :class="
                          expandedTables.has(tableKey(connection.id, schema.name, table.name))
                            ? 'rotate-90'
                            : ''
                        "
                      />
                    </span>
                    <TableIcon class="size-3 shrink-0 text-muted-foreground" />
                    <span class="truncate">{{ table.name }}</span>
                    <!-- passive marker: this table is on the ER canvas -->
                    <span
                      v-if="isTableShown(connection.id, schema.name, table.name)"
                      class="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span v-if="table.kind === 'view'" class="text-4xs text-info-text">V</span>
                    <span class="ml-auto shrink-0 pr-1 text-4xs text-muted-foreground">
                      {{ table.rows_est > 0 ? table.rows_est.toLocaleString() : '' }}
                    </span>
                  </button>

                  <!-- columns: no extra block indent — the rows mirror
                       the table row's chevron+icon advance so column
                       names sit under the table name (text staircase,
                       not container staircase) -->
                  <div v-if="expandedTables.has(tableKey(connection.id, schema.name, table.name))">
                    <div
                      v-for="column in columnsByTable[tableKey(connection.id, schema.name, table.name)] ?? []"
                      :key="column.name"
                      class="mx-1 flex w-[calc(100%-0.5rem)] items-center gap-1 rounded px-1.5 py-0.5 font-mono text-3xs hover:bg-foreground/5"
                      :draggable="isRelationsScope()"
                      @dragstart="
                        onColumnDragStart(connection.id, schema.name, table.name, column.name, $event)
                      "
                    >
                      <span class="-ml-0.5 size-4 shrink-0"></span>
                      <span class="size-3 shrink-0"></span>
                      <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
                      <!-- working-set marker: pinned or connected -->
                      <span
                        v-if="isColumnInWorkingSet(connection.id, schema.name, table.name, column.name)"
                        class="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                      <span
                        v-if="column.is_primary"
                        class="inline-flex items-center rounded bg-warning/15 px-1 text-4xs font-semibold text-warning-text"
                      >
                        <KeyRound class="size-2.5" />
                        PK
                      </span>
                      <span
                        v-if="foreignKeyOf(tableKey(connection.id, schema.name, table.name), column.name)"
                        class="inline-flex items-center rounded bg-info/15 px-1 text-4xs font-semibold text-info-text"
                        :title="`${table.name}.${column.name} → ${fkReference(tableKey(connection.id, schema.name, table.name), column.name)}`"
                      >
                        <GitBranch class="size-2.5" />
                        FK
                      </span>
                      <span class="ml-auto shrink-0 text-muted-foreground">{{ column.type }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- transient type-to-search indicator -->
      <div
        v-if="searchActive"
        class="sticky bottom-0 mx-1 mb-1 flex items-center justify-between rounded border border-border bg-popover px-2 py-0.5 font-mono text-3xs shadow-2"
      >
        <span class="truncate text-muted-foreground">{{ query || ' ' }}</span>
        <span class="shrink-0 text-muted-foreground/60">Esc</span>
      </div>
    </div>

    <!-- schema context menu: "New Query" -->
    <UiPopoverMenu
      :open="!!schemaMenu"
      :x="schemaMenu?.x ?? 0"
      :y="schemaMenu?.y ?? 0"
      @close="schemaMenu = null"
    >
      <UiPopoverItem @click="newQueryFromSchemaMenu">
        <SquareCode class="size-2.5 shrink-0" />
        {{ t('workspace.newQuery') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- connection context menu -->
    <UiPopoverMenu
      :open="!!connectionMenu"
      :x="connectionMenu?.x ?? 0"
      :y="connectionMenu?.y ?? 0"
      @close="connectionMenu = null"
    >
      <UiPopoverItem @click="createConnectionFromMenu">
        <Plus class="size-2.5 shrink-0" />
        {{ t('connections.new') }}
      </UiPopoverItem>
      <UiPopoverItem @click="newQueryFromConnectionMenu">
        <SquareCode class="size-2.5 shrink-0" />
        {{ t('workspace.newQuery') }}
      </UiPopoverItem>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem @click="editConnectionFromMenu">
        <Pencil class="size-2.5 shrink-0" />
        {{ t('connections.edit') }}
      </UiPopoverItem>
      <UiPopoverItem @click="testConnectionFromMenu">
        <Plug class="size-2.5 shrink-0" />
        {{ t('connections.test') }}
      </UiPopoverItem>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem @click="refreshConnectionFromMenu">
        <RefreshCw class="size-2.5 shrink-0" />
        {{ t('connections.refresh') }}
      </UiPopoverItem>
      <UiPopoverItem
        v-if="connectionMenu && expandedConnections.has(connectionMenu.connection.id)"
        @click="collapseConnectionFromMenu"
      >
        <ChevronsDownUp class="size-2.5 shrink-0" />
        {{ t('connections.collapse') }}
      </UiPopoverItem>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem danger @click="askDeleteConnection">
        <Trash2 class="size-2.5 shrink-0" />
        {{ t('connections.remove') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- delete confirmation: removal cascades to relation data -->
    <UiDialog
      v-if="deletingConnection"
      :title="t('connections.deleteTitle', { name: deletingConnection.name })"
      @close="deletingConnection = null"
    >
      <p class="text-xs text-muted-foreground">{{ t('connections.deleteWarning') }}</p>
      <div class="mt-3 flex justify-end gap-2">
        <UiButton variant="default" @click="deletingConnection = null">
          {{ t('connections.cancel') }}
        </UiButton>
        <UiButton variant="danger" @click="confirmDeleteConnection">
          {{ t('connections.remove') }}
        </UiButton>
      </div>
    </UiDialog>

    <!-- table context menu (open data is live; DDL opens the shell) -->
    <UiPopoverMenu
      :open="!!tableMenu"
      :x="tableMenu?.x ?? 0"
      :y="tableMenu?.y ?? 0"
      @close="tableMenu = null"
    >
      <UiPopoverItem @click="openTableFromMenu">
        <TableIcon class="size-2.5 shrink-0" />
        {{ t('tableMenu.openData') }}
      </UiPopoverItem>
      <UiPopoverItem @click="designTableFromMenu">
        <PencilRuler class="size-2.5 shrink-0" />
        {{ t('tableMenu.designTable') }}
      </UiPopoverItem>
      <UiPopoverItem @click="inspectTableFromMenu">
        <FileText class="size-2.5 shrink-0" />
        {{ t('tableMenu.viewDdl') }}
      </UiPopoverItem>
      <UiSubmenuItem>
        <FileOutput class="size-2.5 shrink-0" />
        {{ t('tableMenu.export') }}
        <template #submenu>
          <UiPopoverItem
            v-for="entry in [
              { key: 'csv', format: 'csv' },
              { key: 'json', format: 'json' },
            ]"
            :key="entry.key"
            @click="exportTable(entry.format as ExportFormat)"
          >
            {{ t(`exportMenu.${entry.key}`) }}
          </UiPopoverItem>
          <UiPopoverItem @click="showPlannedNotice()">
            {{ t('exportMenu.xlsx') }}
            <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ t('editorMenu.planned') }}
            </span>
          </UiPopoverItem>
          <div class="mx-2 my-1 h-px bg-border" />
          <UiPopoverItem
            @click="tableExportWizard = tableMenu ? { connectionId: tableMenu.connectionId, schema: tableMenu.schema, table: tableMenu.table } : null; tableMenu = null"
          >
            {{ t('exportMenu.advanced') }}
          </UiPopoverItem>
        </template>
      </UiSubmenuItem>
      <UiPopoverItem mono @click="showPlannedNotice(); tableMenu = null">
        {{ t('tableMenu.copyName') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
    </UiPopoverMenu>

    <UiToast v-if="loadToast" :message="loadToast" @close="loadToast = ''" />
    <UiToast
      v-if="exportNotice"
      :message="exportNotice.message"
      :tone="exportNotice.tone"
      @close="exportNotice = null"
    />

    <!-- advanced export (object level: the whole table) -->
    <ExportDialog
      v-if="tableExportWizard"
      :connection-id="tableExportWizard.connectionId"
      :schema="tableExportWizard.schema"
      :table="tableExportWizard.table"
      @notice="exportNotice = $event"
      @close="tableExportWizard = null"
    />
  </div>
</template>
