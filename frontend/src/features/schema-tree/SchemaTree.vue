<script setup lang="ts">
/**
 * The schema tree: connections as roots (desktop convention — Navicat
 * style), schemas and tables lazy-load per node. One gesture grammar
 * on every level: a single click selects and the chevron expands; a
 * double-click expands connection and schema rows and opens a table's
 * data view.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { RpcError, isDesktop } from '@/api/rpc'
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
  Search,
  Settings2,
  FileText,
  SquareCode,
  Table as TableIcon,
  Trash2,
  X,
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
import ExportWindow from '@/components/export/ExportWindow.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiToast from '@/components/ui/UiToast.vue'
import { queryContextOf, tableContextOf, useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import { tableRefKey } from '@/lib/relationModel'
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
const { connectedColumnSets, pinnedColumnSets } = storeToRefs(relationsStore)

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

// Browser refresh continues the same tab session, so the expansion
// state persists in sessionStorage — per-tab by platform semantics: a
// fresh tab and the desktop shell's launch start clean, which keeps
// the no-startup-restore rule intact where a session really begins.
// Restoring refetches the restored branches; failures stay silent
// like any other load.
const EXPANSION_STORAGE_KEY = 'schema-tree.expansion.v1'

interface StoredExpansion {
  connections: { id: string }[]
  schemas: { connectionId: string; schema: string }[]
  tables: { connectionId: string; schema: string; table: string }[]
}

/** Same degradation contract as the settings store: an entry with any
 *  field outside the contract drops that entry; a blob that fails to
 *  parse or fails the shape check drops the whole restore. */
function parseStoredExpansion(raw: string | null): StoredExpansion | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const candidate = parsed as Record<string, unknown>
  const stringEntries = (value: unknown, keys: string[]): Record<string, string>[] => {
    if (!Array.isArray(value)) return []
    return value.filter(
      (entry): entry is Record<string, string> =>
        typeof entry === 'object' &&
        entry !== null &&
        keys.every((key) => typeof (entry as Record<string, unknown>)[key] === 'string'),
    )
  }
  return {
    connections: stringEntries(candidate.connections, ['id']) as StoredExpansion['connections'],
    schemas: stringEntries(candidate.schemas, ['connectionId', 'schema']) as StoredExpansion['schemas'],
    tables: stringEntries(candidate.tables, ['connectionId', 'schema', 'table']) as StoredExpansion['tables'],
  }
}

function persistExpansion(): void {
  if (isDesktop()) return
  const splitKey = (key: string): { connectionId: string; rest: string } => {
    const i = key.indexOf(':')
    return { connectionId: key.slice(0, i), rest: key.slice(i + 1) }
  }
  const saved: StoredExpansion = {
    connections: [...expandedConnections.value].map((id) => ({ id })),
    schemas: [...expandedSchemas.value].map((key) => {
      const { connectionId, rest } = splitKey(key)
      return { connectionId, schema: rest }
    }),
    tables: [...expandedTables.value].map((key) => {
      const { connectionId, rest } = splitKey(key)
      const dot = rest.indexOf('.')
      return { connectionId, schema: rest.slice(0, dot), table: rest.slice(dot + 1) }
    }),
  }
  try {
    sessionStorage.setItem(EXPANSION_STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // storage unavailable — refresh simply won't restore
  }
}

watch([expandedConnections, expandedSchemas, expandedTables], persistExpansion, { deep: true })

const schemasByConnection = ref<Record<string, Schema[]>>({})
const tablesBySchema = ref<Record<string, TableMeta[]>>({})
const columnsByTable = ref<Record<string, ColumnMeta[]>>({})
const foreignKeysByTable = ref<Record<string, FK[]>>({})

/** The row a single click or right-click selected — one selection for
 *  the whole tree, tagged by level so the per-level key formats cannot
 *  collide. Anchor for future row actions (context menu). */
type TreeLevel = 'connection' | 'schema' | 'table' | 'column'

const selectedNode = ref<{ level: TreeLevel; key: string } | null>(null)

function selectNode(level: TreeLevel, key: string): void {
  selectedNode.value = { level, key }
}

function isSelectedNode(level: TreeLevel, key: string): boolean {
  const selected = selectedNode.value
  return selected?.level === level && selected.key === key
}

/** The table open in the workspace (its data or its structure editor)
 *  follows the active tab. */
const activeTableKey = computed(() => {
  const context = tableContextOf(workspace.activeTab)
  return context ? tableKey(context.connectionId, context.schema, context.table) : ''
})

const treeScroll = ref<HTMLElement | null>(null)

function tableRowClass(key: string): string {
  if (key === activeTableKey.value) return 'bg-accent font-medium text-foreground'
  if (isSelectedNode('table', key)) return 'bg-accent/80'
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

/** A loaded schema's icon turns the glyph-role success green — the
 *  standing "open" signal. The palette's fill and text roles bracket
 *  it (neon / muddy); the glyph step sits between. Unfetched schemas
 *  stay dim (never-probed gray). */
function schemaIconTone(connectionId: string, schemaName: string): string {
  return tablesBySchema.value[schemaKey(connectionId, schemaName)]
    ? 'text-success'
    : 'text-muted-foreground/60'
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

// The persistent search bar opens the panel; the tree keeps
// type-to-search and mirrors the query into the bar. The bar itself is
// a real input: clicking it moves focus there for editing, paste and
// IME anchoring. Matching runs over schema and table names.
const query = ref('')
const searchInput = ref<HTMLInputElement | null>(null)

// While an IME composition runs, keydown only reports interim state;
// the committed text arrives once, in compositionend.
let composing = false

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(event: CompositionEvent): void {
  composing = false
  if (!event.data) return
  query.value += event.data
}

// A non-empty query needs every connection's schema list; the loader
// fetches only what is missing, so repeat calls settle into no-ops.
watch(query, (value) => {
  if (value) void preloadSchemasForSearch()
})

function onTreeKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    searchInput.value?.focus()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (composing || event.isComposing) return
  if (event.key === 'Escape') {
    query.value = ''
    return
  }
  if (event.key === 'Backspace') {
    query.value = query.value.slice(0, -1)
    return
  }
  if (event.key.length === 1) {
    event.preventDefault()
    query.value += event.key
  }
}

function onSearchInput(event: Event): void {
  query.value = (event.target as HTMLInputElement).value
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    query.value = ''
    treeScroll.value?.focus()
  }
}

function onSearchClear(): void {
  query.value = ''
}

/** Searching implies fetching: load the schema list of every
 *  connection. A failure stays silent — the user never clicked that
 *  connection, so it keeps its unprobed tone and still matches by
 *  name. Rendering the branch open is handled at render time; this
 *  leaves no trace in the expansion state. */
async function preloadSchemasForSearch(): Promise<void> {
  await Promise.all(
    connections.value
      .filter((connection) => !schemasByConnection.value[connection.id])
      .map(async (connection) => {
        const reachable = await ensureSchemas(connection.id)
        if (!reachable) delete connectionStates.value[connection.id]
      }),
  )
}

/** During an active query, a connection with matching schemas renders
 *  expanded — the connection-level twin of isSearchRevealed: matches
 *  on children open the branch, matches on the node's own name do
 *  not. Render-level only; the expansion state is untouched. */
function isConnectionSearchRevealed(connectionId: string): boolean {
  if (!namePattern.value) return false
  return visibleSchemasOf(connectionId).length > 0
}

const visibleConnections = computed(() => connections.value)

function schemaKey(connectionId: string, schemaName: string): string {
  return `${connectionId}:${schemaName}`
}

function tableKey(connectionId: string, schemaName: string, tableName: string): string {
  return `${connectionId}:${schemaName}.${tableName}`
}

function columnKey(
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
): string {
  return `${tableKey(connectionId, schemaName, tableName)}::${columnName}`
}

/** The query reads as a wildcard pattern: a space, '%' or '*' separates
 *  segments that must appear in order, and both ends are implicitly
 *  wildcarded, so plain text behaves as a substring search. SQL's '_'
 *  is deliberately not a separator — snake_case names must stay
 *  searchable literally. A literal separator character inside a name is
 *  indistinguishable from the pattern reading, which wins. */
function escapePatternText(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

const namePattern = computed(() => {
  const text = query.value.trim()
  if (!text) return null
  return new RegExp(text.split(/[\s%*]+/).map(escapePatternText).join('.*'), 'i')
})

function visibleSchemasOf(connectionId: string): Schema[] {
  const schemas = schemasByConnection.value[connectionId] ?? []
  const pattern = namePattern.value
  if (!pattern) return schemas
  return schemas.filter(
    (schema) =>
      pattern.test(schema.name) ||
      (tablesBySchema.value[schemaKey(connectionId, schema.name)] ?? []).some((table) =>
        pattern.test(table.name),
      ),
  )
}

function visibleTablesOf(connectionId: string, schemaName: string): TableMeta[] {
  const tables = tablesBySchema.value[schemaKey(connectionId, schemaName)] ?? []
  const pattern = namePattern.value
  if (!pattern || pattern.test(schemaName)) return tables
  return tables.filter((table) => pattern.test(table.name))
}

/** During an active query, a schema whose loaded tables match renders
 *  expanded so the matching rows are actually visible. A schema that
 *  matches by its own name stays collapsed — its matching tables are
 *  unknown relevance, and expanding it would dump the whole list. The
 *  real expansion sets are untouched, so clearing the query restores
 *  the tree shape. */
function isSearchRevealed(connectionId: string, schemaName: string): boolean {
  const pattern = namePattern.value
  if (!pattern || pattern.test(schemaName)) return false
  const tables = tablesBySchema.value[schemaKey(connectionId, schemaName)] ?? []
  return tables.some((table) => pattern.test(table.name))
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
 *  Connection-level failures show up in the connection's status tone;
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
  expandedConnections.value.add(connectionId)
  if (!(await ensureSchemas(connectionId))) return
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  await nextTick()
  treeScroll.value
    ?.querySelector(`[data-schema-key="${schemaKey(connectionId, schemaName)}"]`)
    ?.scrollIntoView({ block: 'center' })
}

/** Refill the expansion sets from sessionStorage and refetch the
 *  caches behind the restored branches (browser refresh only). */
async function restoreExpansion(): Promise<void> {
  if (isDesktop()) return
  const saved = parseStoredExpansion(sessionStorage.getItem(EXPANSION_STORAGE_KEY))
  if (!saved) return
  const schemas = saved.schemas ?? []
  const tables = saved.tables ?? []
  for (const { id } of saved.connections ?? []) {
    expandedConnections.value.add(id)
  }
  for (const { connectionId, schema } of schemas) {
    expandedSchemas.value.add(schemaKey(connectionId, schema))
  }
  for (const { connectionId, schema, table } of tables) {
    expandedTables.value.add(tableKey(connectionId, schema, table))
  }
  await Promise.all(
    connections.value
      .filter((connection) => expandedConnections.value.has(connection.id))
      .map((connection) => ensureSchemas(connection.id)),
  )
  await Promise.all(schemas.map(({ connectionId, schema }) => ensureTables(connectionId, schema)))
  await Promise.all(tables.map(({ connectionId, schema, table }) => ensureColumns(connectionId, schema, table)))
}

defineExpose({ reloadConnections: loadConnections, revealTable })
onMounted(async () => {
  await loadConnections()
  await restoreExpansion()
  // Beyond the browser-refresh restore, the tree carries itself out to
  // the active tab so its context is visible where it lives.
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
  selectNode('connection', connection.id)
  connectionMenu.value = { x: event.clientX, y: event.clientY, connection }
}

function onSchemaContext(event: MouseEvent, connectionId: string, schemaName: string): void {
  selectNode('schema', schemaKey(connectionId, schemaName))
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

// Inline test outcome on the connection row (the same pill style as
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
  // The refresh drops this connection's caches: selections on its
  // children would re-render stale, so they die with the prefix match.
  // The connection row itself stays selected — the refresh does not
  // change which connection it is, and its key is the bare id.
  if (selectedNode.value?.key.startsWith(prefix)) selectedNode.value = null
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
  // The highlight follows the menu: right-click selects the row it targets.
  selectNode('table', tableKey(connectionId, schemaName, tableName))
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

// --- table export (object level: the whole table, no filter). The
// menu entry opens the export window directly — format and options
// live in the window. ---
const tableExportWizard = ref<{ connectionId: string; schema: string; table: string } | null>(null)

function openExportFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  tableExportWizard.value = {
    connectionId: menu.connectionId,
    schema: menu.schema,
    table: menu.table,
  }
  tableMenu.value = null
}
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- persistent search bar with the panel's three actions beside it:
         the tree mirrors typed queries into the input; Esc clears (from
         either surface) -->
    <div class="flex h-7 shrink-0 items-center gap-1.5 px-2">
      <Search class="size-3 shrink-0 text-muted-foreground" />
      <input
        ref="searchInput"
        :value="query"
        :placeholder="t('schemaTree.searchPlaceholder')"
        class="h-full min-w-0 flex-1 bg-transparent text-2xs outline-none placeholder:text-muted-foreground/60"
        @input="onSearchInput"
        @keydown="onSearchKeydown"
      />
      <button
        v-if="query"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('schemaTree.searchClear')"
        @click="onSearchClear"
      >
        <X class="size-3" />
      </button>
      <button
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('relations.title')"
        @click="emit('open-relations')"
      >
        <Network class="size-3" />
      </button>
      <button
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('connections.title')"
        @click="emit('open-connections')"
      >
        <Settings2 class="size-3" />
      </button>
      <button
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('connections.new')"
        @click="emit('create-connection')"
      >
        <Plus class="size-3" />
      </button>
    </div>

    <div
      ref="treeScroll"
      role="tree"
      class="relative flex-1 overflow-auto p-1 text-2xs outline-none"
      tabindex="0"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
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
        <div v-for="connection in visibleConnections" :key="connection.id" role="none">
          <!-- connection root: type icon in a status tone (spinner while
               loading) + name + readonly badge -->
          <button
            role="treeitem"
            class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left hover:bg-foreground/5"
            :class="isSelectedNode('connection', connection.id) ? 'bg-accent/80' : ''"
            :aria-expanded="expandedConnections.has(connection.id) || isConnectionSearchRevealed(connection.id)"
            :aria-selected="isSelectedNode('connection', connection.id)"
            :title="connectionTitle(connection)"
            @click="selectNode('connection', connection.id)"
            @dblclick="toggleConnection(connection)"
            @contextmenu.prevent="onConnectionContext($event, connection)"
          >
            <!-- double-click is stopped as well: a rapid chevron
                 double-click must not bubble to the row's open gesture -->
            <span
              class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
              @click.stop="toggleConnection(connection)"
              @dblclick.stop
            >
              <ChevronRight
                class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                :class="expandedConnections.has(connection.id) ? 'rotate-90' : ''"
              />
            </span>
            <Loader2
              v-if="connectionStates[connection.id]?.status === 'loading'"
              class="size-4 shrink-0 animate-spin text-muted-foreground"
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
              class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
            >
              {{ t('connections.readonly') }}
            </span>
            <span
              v-if="connectionTests[connection.id]"
              class="shrink-0 rounded-full px-1.5 py-px text-3xs font-medium"
              :class="
                connectionTests[connection.id].ok
                  ? 'bg-success/12 text-success-text'
                  : 'bg-error/12 text-error-text'
              "
            >
              {{ connectionTests[connection.id].text }}
            </span>
          </button>

          <!-- schemas -->
          <div
            v-if="expandedConnections.has(connection.id) || isConnectionSearchRevealed(connection.id)"
            role="group"
            class="ml-4"
          >
            <div v-for="schema in visibleSchemasOf(connection.id)" :key="schema.name" role="none">
              <button
                role="treeitem"
                class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left hover:bg-foreground/5"
                :class="
                  isSelectedNode('schema', schemaKey(connection.id, schema.name))
                    ? 'bg-accent/80'
                    : ''
                "
                :data-schema-key="schemaKey(connection.id, schema.name)"
                :aria-expanded="
                  expandedSchemas.has(schemaKey(connection.id, schema.name)) ||
                  isSearchRevealed(connection.id, schema.name)
                "
                :aria-selected="isSelectedNode('schema', schemaKey(connection.id, schema.name))"
                @click="selectNode('schema', schemaKey(connection.id, schema.name))"
                @dblclick="toggleSchema(connection.id, schema.name)"
                @contextmenu.prevent="onSchemaContext($event, connection.id, schema.name)"
              >
                <span
                  class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
                  @click.stop="toggleSchema(connection.id, schema.name)"
                  @dblclick.stop
                >
                  <ChevronRight
                    class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                    :class="
                      expandedSchemas.has(schemaKey(connection.id, schema.name)) ? 'rotate-90' : ''
                    "
                  />
                </span>
                <!-- load state reads from two slots: the icon stays dim
                     until first fetch and turns green once loaded, and
                     the table count appears with the cache — absent /
                     0 / N covers unloaded / loaded-but-empty / loaded -->
                <Database
                  class="size-4 shrink-0"
                  :class="schemaIconTone(connection.id, schema.name)"
                />
                <span
                  class="truncate"
                  :class="isSystemSchema(schema.name) ? 'text-muted-foreground' : 'font-medium'"
                >
                  {{ schema.name }}
                </span>
                <span
                  v-if="tablesBySchema[schemaKey(connection.id, schema.name)]"
                  class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground"
                >
                  {{ tablesBySchema[schemaKey(connection.id, schema.name)]?.length }}
                </span>
              </button>

              <!-- tables -->
              <div
                v-if="expandedSchemas.has(schemaKey(connection.id, schema.name)) || isSearchRevealed(connection.id, schema.name)"
                role="group"
                class="ml-4"
              >
                <div v-for="table in visibleTablesOf(connection.id, schema.name)" :key="table.name" role="none">
                  <button
                    role="treeitem"
                    class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left hover:bg-foreground/5"
                    :class="tableRowClass(tableKey(connection.id, schema.name, table.name))"
                    :data-table-key="tableKey(connection.id, schema.name, table.name)"
                    :aria-expanded="expandedTables.has(tableKey(connection.id, schema.name, table.name))"
                    :aria-selected="
                      tableKey(connection.id, schema.name, table.name) === activeTableKey ||
                      isSelectedNode('table', tableKey(connection.id, schema.name, table.name))
                    "
                    :draggable="isRelationsScope()"
                    @click="selectNode('table', tableKey(connection.id, schema.name, table.name))"
                    @dblclick="workspace.openTable(connection.id, schema.name, table.name)"
                    @contextmenu.prevent="onTableContext($event, connection.id, schema.name, table.name)"
                    @dragstart="onDragStart(connection.id, schema.name, table.name, $event)"
                    @mouseenter="schedulePrefetch(connection.id, schema.name, table.name)"
                    @mouseleave="cancelPrefetch"
                  >
                    <!-- sole expansion trigger: keeps single-click free for
                         selection and double-click for opening data -->
                    <span
                      class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
                      @click.stop="toggleTable(connection.id, schema.name, table.name)"
                      @dblclick.stop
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
                    <TableIcon class="size-4 shrink-0 text-muted-foreground" />
                    <span class="truncate">{{ table.name }}</span>
                    <!-- passive marker: this table is on the ER canvas -->
                    <span
                      v-if="isTableShown(connection.id, schema.name, table.name)"
                      class="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <!-- metadata slot: view mark and row estimate, right
                         aligned on the shared grid -->
                    <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                      <span v-if="table.kind === 'view'" class="font-medium text-info-text">V</span>
                      <span v-if="table.rows_est > 0" class="tabular-nums text-muted-foreground">
                        {{ table.rows_est.toLocaleString() }}
                      </span>
                    </span>
                  </button>

                  <!-- columns: one true indent step (16px) deeper than
                       their table; the reserved arrow and icon slots
                       keep the shared row skeleton, so the name sits
                       exactly one indent step deeper -->
                  <div
                    v-if="expandedTables.has(tableKey(connection.id, schema.name, table.name))"
                    role="group"
                    class="ml-4"
                  >
                    <button
                      v-for="column in columnsByTable[tableKey(connection.id, schema.name, table.name)] ?? []"
                      :key="column.name"
                      role="treeitem"
                      class="flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left hover:bg-foreground/5"
                      :class="
                        isSelectedNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                          ? 'bg-accent/80'
                          : ''
                      "
                      :aria-selected="
                        isSelectedNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      :draggable="isRelationsScope()"
                      @click="
                        selectNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      @dragstart="
                        onColumnDragStart(connection.id, schema.name, table.name, column.name, $event)
                      "
                    >
                      <span class="size-4 shrink-0"></span>
                      <span class="size-4 shrink-0"></span>
                      <span class="truncate" :class="column.is_primary ? 'font-semibold' : ''">
                        {{ column.name }}
                      </span>
                      <!-- working-set marker: pinned or connected -->
                      <span
                        v-if="isColumnInWorkingSet(connection.id, schema.name, table.name, column.name)"
                        class="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                      <span
                        v-if="column.is_primary"
                        class="inline-flex items-center gap-0.5 rounded bg-warning/12 px-1 text-3xs font-semibold text-warning-text"
                      >
                        <KeyRound class="size-2.5" />
                        PK
                      </span>
                      <span
                        v-if="foreignKeyOf(tableKey(connection.id, schema.name, table.name), column.name)"
                        class="inline-flex items-center gap-0.5 rounded bg-info/12 px-1 text-3xs font-semibold text-info-text"
                        :title="`${table.name}.${column.name} → ${fkReference(tableKey(connection.id, schema.name, table.name), column.name)}`"
                      >
                        <GitBranch class="size-2.5" />
                        FK
                      </span>
                      <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">
                        {{ column.type }}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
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

    <!-- table context menu (open data works; DDL opens the shell) -->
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
      <UiPopoverItem @click="openExportFromMenu">
        <FileOutput class="size-2.5 shrink-0" />
        {{ t('tableMenu.export') }}
      </UiPopoverItem>
      <UiPopoverItem mono @click="showPlannedNotice(); tableMenu = null">
        {{ t('tableMenu.copyName') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
    </UiPopoverMenu>

    <UiToast v-if="loadToast" :message="loadToast" @close="loadToast = ''" />

    <!-- table export (object level: the whole table) -->
    <ExportWindow
      v-if="tableExportWizard"
      :connection-id="tableExportWizard.connectionId"
      :schema="tableExportWizard.schema"
      :table="tableExportWizard.table"
      @close="tableExportWizard = null"
    />
  </div>
</template>
