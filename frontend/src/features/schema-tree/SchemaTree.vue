<script setup lang="ts">
/**
 * The schema tree: connections as roots (desktop convention — Navicat
 * style), schemas and tables lazy-load per node. Table rows separate
 * their gestures: the chevron expands columns, a single click selects
 * (anchor for future row actions), a double-click opens the data view.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import {
  ChevronDown,
  ChevronRight,
  Database,
  GitBranch,
  KeyRound,
  Network,
  Plus,
  Settings2,
  FileText,
  SquareCode,
  Table as TableIcon,
} from 'lucide-vue-next'
import { listConnections, type ConnConfig } from '@/features/connections/connection'
import { rpcErrorMessage } from '@/lib/errors'
import { showPlannedNotice } from '@/lib/plannedNotice'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiToast from '@/components/ui/UiToast.vue'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import { tableRefKey } from '@/features/relations/relationTypes'
import { useErCardState } from '@/features/relations/erNodeData'
import {
  clearMetadataCache,
  fetchColumns,
  fetchForeignKeys,
  fetchSchemas,
  fetchTables,
  isSystemSchema,
  sortSchemas,
  type ColumnMeta,
  type FK,
  type Schema,
  type TableMeta,
} from './schemaTree'

const emit = defineEmits<{ 'open-connections': []; 'open-relations': [] }>()

// Relations mode adapts row affordances: table rows become draggable
// onto the ER canvas and carry an on-canvas marker. Workspace behavior
// (select on click, open data on dblclick) is unchanged.
const props = defineProps<{ relationsMode?: boolean }>()

const { t } = useI18n()
const workspace = useWorkspaceStore()
const relationsStore = useRelationsStore()
const { connectedColumnSets, pinnedColumnSets } = useErCardState()

const connections = ref<ConnConfig[]>([])
const loadingConnections = ref(true)
const loadError = ref('')

/** A per-node fetch failure announced as a toast — a transient
 *  operation result. Durable reachability stays visible as the
 *  connection status dot (unreachable = grey). */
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

/** The table whose data is open in the workspace follows the active tab. */
const activeTableKey = computed(() => {
  const tab = workspace.activeTab
  return tab?.kind === 'table' ? tableKey(tab.connectionId, tab.schema, tab.table) : ''
})

function tableRowClass(key: string): string {
  if (key === activeTableKey.value) return 'bg-accent font-medium text-foreground'
  if (key === selectedTableKey.value) return 'bg-accent/60'
  return ''
}

/** A green dot once this connection's schemas have loaded — the tree's
 *  "known reachable" signal, Mac status-dot style. */
function connectionOnline(connectionId: string): boolean {
  return !!schemasByConnection.value[connectionId]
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

/** Searching implies expanding: load schemas of every connection. */
async function preloadSchemasForSearch(): Promise<void> {
  await Promise.all(
    connections.value
      .filter((connection) => !schemasByConnection.value[connection.id])
      .map(async (connection) => {
        try {
          schemasByConnection.value[connection.id] = sortSchemas(
            await fetchSchemas(connection.id),
          )
          expandedConnections.value.add(connection.id)
        } catch {
          // Connection unreachable: its name still matches the filter.
        }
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

// Expansion persistence: survives reloads (localStorage, like the
// workspace tabs). Structured entries instead of flat keys, so the
// restore never has to parse identifiers back apart.
interface PersistedExpansion {
  connections: string[]
  schemas: { c: string; s: string }[]
  tables: { c: string; s: string; t: string }[]
}

const EXPANSION_KEY = 'kingfisher.schemaTree'

function persistExpansion(): void {
  const persisted: PersistedExpansion = {
    connections: [...expandedConnections.value],
    schemas: [...expandedSchemas.value].map((key) => {
      const [c, s] = key.split(':')
      return { c, s }
    }),
    tables: [...expandedTables.value].map((key) => {
      const [c, rest] = key.split(':')
      const dot = rest.indexOf('.')
      return { c, s: rest.slice(0, dot), t: rest.slice(dot + 1) }
    }),
  }
  localStorage.setItem(EXPANSION_KEY, JSON.stringify(persisted))
}

/** Loaders shared by toggles and the reload restore; each fetches only
 *  what is missing and announces failures through the toast. The banner
 *  (loadError) stays reserved for the connection list itself failing —
 *  the one case with no tree to show. */
async function ensureSchemas(connectionId: string): Promise<boolean> {
  if (schemasByConnection.value[connectionId]) return true
  try {
    schemasByConnection.value[connectionId] = sortSchemas(await fetchSchemas(connectionId))
    return true
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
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
    persistExpansion()
    return
  }
  expanded.add(connection.id)
  persistExpansion()
  await ensureSchemas(connection.id)
}

async function toggleSchema(connectionId: string, schemaName: string): Promise<void> {
  const key = schemaKey(connectionId, schemaName)
  const expanded = expandedSchemas.value
  if (expanded.has(key)) {
    expanded.delete(key)
    persistExpansion()
    return
  }
  expanded.add(key)
  persistExpansion()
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
    persistExpansion()
    return
  }
  expanded.add(key)
  persistExpansion()
  await ensureColumns(connectionId, schemaName, tableName)
}

/** Restore the persisted expansion level by level — only the expanded
 *  paths are fetched, exactly what re-clicking them would load. */
async function restoreExpansion(): Promise<void> {
  let saved: PersistedExpansion
  try {
    saved = JSON.parse(localStorage.getItem(EXPANSION_KEY) ?? '') as PersistedExpansion
  } catch {
    return
  }

  const knownConnections = new Set(connections.value.map((connection) => connection.id))
  for (const connectionId of saved.connections) {
    if (!knownConnections.has(connectionId)) continue
    expandedConnections.value.add(connectionId)
    await ensureSchemas(connectionId)
  }
  for (const { c, s } of saved.schemas) {
    const key = schemaKey(c, s)
    if (!expandedConnections.value.has(c)) continue
    expandedSchemas.value.add(key)
    await ensureTables(c, s)
  }
  for (const { c, s, t } of saved.tables) {
    const schemaKeyOfTable = schemaKey(c, s)
    if (!expandedSchemas.value.has(schemaKeyOfTable)) continue
    const loaded = tablesBySchema.value[schemaKeyOfTable] ?? []
    if (!loaded.some((table) => table.name === t)) continue
    expandedTables.value.add(tableKey(c, s, t))
    await ensureColumns(c, s, t)
  }
}

defineExpose({ reloadConnections: loadConnections })
onMounted(async () => {
  await loadConnections()
  await restoreExpansion()
})

// --- context menu: "New Query" on connections and schemas ---
const contextMenu = ref<{ x: number; y: number; connectionId: string; schema?: string } | null>(null)

function onConnectionContext(event: MouseEvent, connection: ConnConfig): void {
  contextMenu.value = { x: event.clientX, y: event.clientY, connectionId: connection.id }
}

function onSchemaContext(event: MouseEvent, connectionId: string, schemaName: string): void {
  contextMenu.value = { x: event.clientX, y: event.clientY, connectionId, schema: schemaName }
}

function newQueryFromMenu(): void {
  const menu = contextMenu.value
  if (!menu) return
  // Connection-level entry defaults to the connection's database.
  const schema =
    menu.schema ?? connections.value.find((entry) => entry.id === menu.connectionId)?.database ?? ''
  workspace.openQuery(menu.connectionId, schema)
  contextMenu.value = null
}

// --- table context menu: open data (existing) plus the DDL shell and
// copy-name (planned actions surface the notice). ---
const tableMenu = ref<{
  x: number
  y: number
  connectionId: string
  schema: string
  table: string
} | null>(null)

const ddlTarget = ref<{ connectionId: string; schema: string; table: string } | null>(null)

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

function openDdlFromMenu(): void {
  const menu = tableMenu.value
  if (!menu) return
  ddlTarget.value = { connectionId: menu.connectionId, schema: menu.schema, table: menu.table }
  tableMenu.value = null
}

// TODO(phase-4): copy table name; the DDL dialog fetches and renders
// SHOW CREATE TABLE via the free-SQL channel.
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- section header: connections title + add -->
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
          <Network class="size-3.5" />
        </button>
        <button
          class="cursor-pointer rounded p-1 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :title="t('connections.new')"
          @click="emit('open-connections')"
        >
          <Plus class="size-3.5" />
        </button>
      </div>
    </div>

    <div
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
        <p v-if="loadError" class="px-2 py-1 text-3xs text-error">{{ loadError }}</p>
        <div v-if="connections.length === 0" class="px-2 py-2">
          <p class="text-3xs text-muted-foreground">{{ t('schemaTree.empty') }}</p>
          <button
            class="mt-1 cursor-pointer text-3xs text-primary hover:underline"
            @click="emit('open-connections')"
          >
            {{ t('connections.new') }}
          </button>
        </div>
        <div v-for="connection in visibleConnections" :key="connection.id">
          <!-- connection root: status dot + name + hover-revealed manage -->
          <div
            class="group flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
            :title="`${connection.name} · ${connection.driver} · ${connection.host}:${connection.port}`"
            @click="toggleConnection(connection)"
            @contextmenu.prevent="onConnectionContext($event, connection)"
          >
            <component
              :is="expandedConnections.has(connection.id) ? ChevronDown : ChevronRight"
              class="size-3 shrink-0 text-muted-foreground"
            />
            <span
              class="size-2 shrink-0 rounded-full"
              :class="connectionOnline(connection.id) ? 'bg-success' : 'bg-muted-foreground/40'"
            />
            <span class="truncate font-medium">{{ connection.name }}</span>
            <button
              class="hidden shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground group-hover:block"
              :title="t('connections.title')"
              @click.stop="emit('open-connections')"
            >
              <Settings2 class="size-3" />
            </button>
          </div>

          <!-- schemas -->
          <div v-if="expandedConnections.has(connection.id)" class="ml-3">
            <div v-for="schema in visibleSchemasOf(connection.id)" :key="schema.name">
              <button
                class="mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
                @click="toggleSchema(connection.id, schema.name)"
                @contextmenu.prevent="onSchemaContext($event, connection.id, schema.name)"
              >
                <component
                  :is="
                    expandedSchemas.has(schemaKey(connection.id, schema.name))
                      ? ChevronDown
                      : ChevronRight
                  "
                  class="size-3 shrink-0 text-muted-foreground"
                />
                <Database class="size-3 shrink-0 text-muted-foreground" />
                <span
                  class="truncate"
                  :class="isSystemSchema(schema.name) ? 'text-muted-foreground' : 'font-medium'"
                >
                  {{ schema.name }}
                </span>
              </button>

              <!-- tables -->
              <div v-if="expandedSchemas.has(schemaKey(connection.id, schema.name))" class="ml-3">
                <div v-for="table in visibleTablesOf(connection.id, schema.name)" :key="table.name">
                  <button
                    class="mx-1 flex w-[calc(100%-0.5rem)] cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-left hover:bg-foreground/5"
                    :class="tableRowClass(tableKey(connection.id, schema.name, table.name))"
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
                      <component
                        :is="
                          expandedTables.has(tableKey(connection.id, schema.name, table.name))
                            ? ChevronDown
                            : ChevronRight
                        "
                        class="size-3 text-muted-foreground"
                      />
                    </span>
                    <TableIcon class="size-3 shrink-0 text-muted-foreground" />
                    <span class="truncate">{{ table.name }}</span>
                    <!-- passive marker: this table is on the ER canvas -->
                    <span
                      v-if="isTableShown(connection.id, schema.name, table.name)"
                      class="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span v-if="table.kind === 'view'" class="text-4xs text-info">V</span>
                    <span class="ml-auto shrink-0 pr-1 text-4xs text-muted-foreground">
                      {{ table.rows_est > 0 ? table.rows_est.toLocaleString() : '' }}
                    </span>
                  </button>

                  <!-- columns -->
                  <div
                    v-if="expandedTables.has(tableKey(connection.id, schema.name, table.name))"
                    class="ml-4"
                  >
                    <div
                      v-for="column in columnsByTable[tableKey(connection.id, schema.name, table.name)] ?? []"
                      :key="column.name"
                      class="flex items-center gap-1 px-1.5 py-0.5 font-mono text-3xs"
                      :draggable="isRelationsScope()"
                      @dragstart="
                        onColumnDragStart(connection.id, schema.name, table.name, column.name, $event)
                      "
                    >
                      <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
                      <!-- working-set marker: pinned or connected -->
                      <span
                        v-if="isColumnInWorkingSet(connection.id, schema.name, table.name, column.name)"
                        class="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                      <span
                        v-if="column.is_primary"
                        class="inline-flex items-center rounded bg-warning/15 px-1 text-4xs font-semibold text-warning"
                      >
                        <KeyRound class="size-2.5" />
                        PK
                      </span>
                      <span
                        v-if="foreignKeyOf(tableKey(connection.id, schema.name, table.name), column.name)"
                        class="inline-flex items-center rounded bg-info/15 px-1 text-4xs font-semibold text-info"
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

    <!-- "New Query" context menu -->
    <UiPopoverMenu
      :open="!!contextMenu"
      :x="contextMenu?.x ?? 0"
      :y="contextMenu?.y ?? 0"
      @close="contextMenu = null"
    >
      <UiPopoverItem @click="newQueryFromMenu">
        <SquareCode class="size-3 text-primary" />
        {{ t('workspace.newQuery') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- table context menu (open data is live; DDL opens the shell) -->
    <UiPopoverMenu
      :open="!!tableMenu"
      :x="tableMenu?.x ?? 0"
      :y="tableMenu?.y ?? 0"
      @close="tableMenu = null"
    >
      <UiPopoverItem @click="openTableFromMenu">
        <TableIcon class="size-3 text-primary" />
        {{ t('tableMenu.openData') }}
      </UiPopoverItem>
      <UiPopoverItem @click="openDdlFromMenu">
        <FileText class="size-3 text-primary" />
        {{ t('tableMenu.viewDdl') }}
      </UiPopoverItem>
      <UiPopoverItem mono @click="showPlannedNotice(); tableMenu = null">
        {{ t('tableMenu.copyName') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- DDL viewer shell: the statement and rendering arrive in phase 4 -->
    <UiDialog v-if="ddlTarget" :title="`${ddlTarget.schema}.${ddlTarget.table}`" @close="ddlTarget = null">
      <UiStatePanel :message="t('tableMenu.ddlPlanned')" />
    </UiDialog>

    <UiToast v-if="loadToast" :message="loadToast" @close="loadToast = ''" />
  </div>
</template>
