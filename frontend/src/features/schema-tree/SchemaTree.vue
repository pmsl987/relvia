<script setup lang="ts">
/**
 * The schema tree: connections as roots (desktop convention — Navicat
 * style). Opening a connection is the one fetch gesture — the schema
 * list and the instance-wide table-name list load together — and
 * expanding or collapsing afterwards only shows or hides what is
 * already in hand. One gesture grammar on every level: a single click
 * selects and the chevron expands; a double-click expands connection
 * and schema rows and opens a table's data view. The keyboard rides
 * the same grammar: the selection is the cursor, the arrows walk and
 * branch the tree, Enter acts like the double-click.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { RpcError, isDesktop } from '@/api/rpc'
import {
  ChevronRight,
  Copy,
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
  RotateCw,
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
import { copyText } from '@/lib/clipboard'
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
  fetchTableNames,
  fetchTables,
  invalidateColumns,
  invalidateForeignKeys,
  type ColumnMeta,
  type FK,
  type Schema,
  type TableMeta,
  type TableName,
} from '@/api/metadata'
import {
  buildSearchFilter,
  isSystemSchema,
  sortSchemas,
  type SearchFilterEntry,
} from './schemaTree'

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

/** Row-sized feedback around the child fetches: an in-flight fetch
 *  spins the row's icon slot. A failed fetch announces through the
 *  toast and the branch closes again — the failure is transient and
 *  synchronous with the click, so the standing red icon stays a
 *  connection-level signal only. Re-expanding is the retry: the cache
 *  only fills on success, so the next expand refetches. */
const loadingNodes = ref(new Set<string>())

/** The row a single click or right-click selected — one selection for
 *  the whole tree, tagged by level so the per-level key formats cannot
 *  collide. Anchor for future row actions (context menu). */
type TreeLevel = 'connection' | 'schema' | 'table' | 'column'

const selectedNode = ref<{ level: TreeLevel; key: string } | null>(null)

/** Set when the selection changes under an active query — the search
 *  picked something, so clearing the query owes it a reveal. */
let pickedDuringSearch = false

function selectNode(level: TreeLevel, key: string): void {
  if (queryActive.value) pickedDuringSearch = true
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

/** The table row's state class. The hover tint joins the default
 *  branch: the :hover variant out-specifies a plain background class,
 *  so a selected or active row must not also carry it — otherwise its
 *  highlight only surfaces once the pointer leaves. */
function tableRowClass(key: string): string {
  if (key === activeTableKey.value) return 'bg-accent font-medium text-foreground'
  if (isSelectedNode('table', key)) return 'bg-accent/80'
  return 'hover:bg-foreground/5'
}

/** Error detail for the row's hover title (empty unless failed). */
function connectionError(connectionId: string): string {
  const state = connectionStates.value[connectionId]
  return state?.status === 'error' ? (state.message ?? '') : ''
}

/** The icon color IS the status, and the connection is the only level
 *  that carries one: brand = opened, muted = never opened, error =
 *  failed (the spinner replaces it while opening). A visible schema
 *  row belongs to an opened connection, so schemas carry no state of
 *  their own. */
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

/** A schema with its table list in hand reads green; without one
 *  (list still in flight, or its fetch failed) it stays dim. */
function schemaIconTone(connectionId: string, schemaName: string): string {
  return tablesBySchema.value[schemaKey(connectionId, schemaName)]
    ? 'text-success'
    : 'text-muted-foreground/60'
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

// Search is a filter and purely local: it matches over the name lists
// the opened connections already hold, and while a query is active the
// tree renders only the hits plus their ancestor paths — rendered
// reveal, without touching the expansion state, so clearing the query
// brings back the exact tree from before. Typing never scrolls,
// selects, or steals focus; ↑/↓ walk the visible hits and Enter opens
// the current one. The persistent bar is the typing surface — typing
// from the tree hands focus to it, ↓ hands it back to the walk.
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

// One watcher rides the query — the clear transition. A selection made
// during the search marked "take me there": the picked row's path
// expands and the tree scrolls to it, instead of leaving the selection
// invisible inside a collapsed branch. A clear without a search-time
// selection restores the tree untouched.
watch(query, (value, previous) => {
  if (value || !previous || !pickedDuringSearch) return
  pickedDuringSearch = false
  void revealSelected()
})

/** Reveal the search-time selection: expand its path and scroll the
 *  row into view — the same "take me there" a tab reveal performs.
 *  Row identifiers come from the selection key, whose formats are the
 *  documented per-level ones (the row itself may not render after the
 *  tree is restored). */
async function revealSelected(): Promise<void> {
  const selected = selectedNode.value
  if (!selected || selected.level === 'column') return
  if (selected.level === 'connection') {
    // The connection row always renders after the restore — it only
    // needs to be brought on screen.
    await nextTick()
    rowElement('connection', selected.key)?.scrollIntoView({ block: 'center' })
    return
  }
  const split = selected.key.indexOf(':')
  if (split === -1) return
  const connectionId = selected.key.slice(0, split)
  const rest = selected.key.slice(split + 1)
  expandedConnections.value.add(connectionId)
  if (selected.level === 'schema') {
    expandedSchemas.value.add(selected.key)
  } else {
    const dot = rest.indexOf('.')
    if (dot === -1) return
    expandedSchemas.value.add(schemaKey(connectionId, rest.slice(0, dot)))
  }
  await nextTick()
  rowElement(selected.level, selected.key)?.scrollIntoView({ block: 'center' })
}

function onTreeKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    focusSearchInput()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (composing || event.isComposing) return
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      moveCursor(1)
      return
    case 'ArrowUp':
      event.preventDefault()
      moveCursor(-1)
      return
    case 'ArrowRight':
      event.preventDefault()
      expandCursorRow()
      return
    case 'ArrowLeft':
      event.preventDefault()
      collapseCursorRow()
      return
    case 'Enter':
      // suppress the focused row button's click activation; Enter
      // carries the row's double-click meaning instead
      event.preventDefault()
      activateCursorRow()
      return
    case 'Escape':
      query.value = ''
      return
    case 'Backspace':
      // nothing to delete — keep the focus where it is
      if (!query.value) return
      query.value = query.value.slice(0, -1)
      focusSearchInput()
      return
  }
  if (event.key.length === 1) {
    event.preventDefault()
    query.value += event.key
    focusSearchInput()
  }
}

/** Take real-input mode: focus the search input with the caret at the
 *  end of the query — programmatic focus alone may land it elsewhere. */
function focusSearchInput(): void {
  const input = searchInput.value
  if (!input) return
  input.focus()
  const end = input.value.length
  input.setSelectionRange(end, end)
}

function onSearchInput(event: Event): void {
  query.value = (event.target as HTMLInputElement).value
}

function onSearchKeydown(event: KeyboardEvent): void {
  // IME composition owns these keys: ↓/↑ pick candidates and Enter
  // commits the composition text — none of them may walk the tree or
  // open a row.
  if (event.isComposing) return
  if (event.key === 'Escape') {
    query.value = ''
    treeScroll.value?.focus()
    return
  }
  // While the box owns the keyboard, ↑/↓ hop the matches and Enter
  // opens the current one — the first, when nothing is selected yet.
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveCursor(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveCursor(-1)
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (namePattern.value && walkIndex.value === 0) moveCursor(1)
    activateCursorRow()
  }
}

function onSearchClear(): void {
  query.value = ''
  // the X button unmounts on clear (v-if="query"); without this the
  // focus would drop to the body. It returns to the tree — clearing is
  // not an intent to edit the query, and the arrows and type-ahead
  // stay live there.
  treeScroll.value?.focus()
}

/** Searching touches no server: the scope is the opened connections'
 *  name lists, read from the caches. Under a query an opened
 *  connection with no hits vanishes (searched, genuinely absent) while
 *  an unopened one stays as a muted row — the visible scope boundary:
 *  it was never searched, so its silence says nothing. */
function connectionOutsideScope(connectionId: string): boolean {
  return queryActive.value && !connectionHasHits(connectionId)
}

const visibleConnections = computed(() =>
  queryActive.value
    ? connections.value.filter(
        (connection) =>
          connectionHasHits(connection.id) || !schemasByConnection.value[connection.id],
      )
    : connections.value,
)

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

/** The same segments the filter reads, compiled with capture groups and
 *  the indices flag, so nameParts can locate each segment's match. */
const highlightPattern = computed(() => {
  const segments = query.value
    .trim()
    .split(/[\s%*]+/)
    .filter((segment) => segment !== '')
  if (segments.length === 0) return null
  return new RegExp(segments.map((segment) => `(${escapePatternText(segment)})`).join('.*'), 'id')
})

interface NamePart {
  text: string
  hit: boolean
}

/** Split a name around the query's segment matches: matched stretches
 *  come back flagged, in order, with the between-text kept. Without a
 *  query (or no match on this name) the name comes back whole. */
function nameParts(name: string): NamePart[] {
  const match = highlightPattern.value?.exec(name)
  const indices = match?.indices
  if (!indices) return [{ text: name, hit: false }]
  const parts: NamePart[] = []
  let cursor = 0
  for (let group = 1; group < indices.length; group++) {
    const range = indices[group]
    if (!range) continue
    const [start, end] = range
    if (start > cursor) parts.push({ text: name.slice(cursor, start), hit: false })
    parts.push({ text: name.slice(start, end), hit: true })
    cursor = end
  }
  if (cursor < name.length) parts.push({ text: name.slice(cursor), hit: false })
  return parts
}

function schemasOf(connectionId: string): Schema[] {
  return schemasByConnection.value[connectionId] ?? []
}

function tablesOf(connectionId: string, schemaName: string): TableMeta[] {
  return tablesBySchema.value[schemaKey(connectionId, schemaName)] ?? []
}

/** The filtered render: under a query only the name hits and their
 *  ancestor paths render — a schema hit shows the schema row itself,
 *  never its whole table list. Rendering reveals a hit's branch
 *  without touching the expansion state, so clearing the query brings
 *  back the tree from before (a search-time selection adds its own
 *  reveal). The whole filter is one computed: the template reads its
 *  cached result per row instead of rescanning the loaded names on
 *  every render — one keystroke, one scan. */
const filterModel = computed(() => {
  const pattern = namePattern.value
  if (!pattern) return null
  return buildSearchFilter(connections.value, schemasByConnection.value, tablesBySchema.value, pattern)
})

const queryActive = computed(() => filterModel.value !== null)

function schemaRenderOpen(connectionId: string, schemaName: string): boolean {
  if (expandedSchemas.value.has(schemaKey(connectionId, schemaName))) return true
  return (
    filterModel.value
      ?.get(connectionId)
      ?.some((entry: SearchFilterEntry) => entry.schema.name === schemaName) ?? false
  )
}

function connectionHasHits(connectionId: string): boolean {
  return filterModel.value?.has(connectionId) ?? false
}

function visibleSchemas(connectionId: string): Schema[] {
  const filtered = filterModel.value?.get(connectionId)
  if (!filtered) return schemasOf(connectionId)
  return filtered.map((entry) => entry.schema)
}

function visibleTables(connectionId: string, schemaName: string): TableMeta[] {
  const filtered = filterModel.value?.get(connectionId)
  if (!filtered) return tablesOf(connectionId, schemaName)
  return filtered.find((entry) => entry.schema.name === schemaName)?.tables ?? []
}

// --- keyboard navigation (roving tabindex) ---
// The selection doubles as the cursor: the selected row owns the tree's
// single tab stop, and the arrows move the selection. Focus visibility
// rides the same highlight — the cursor row is always the selected row,
// so no separate focus ring is drawn. The flattened visible tree below
// is the track they walk — it restates the template's nesting
// conditions, so the two must change together.

type TreeRow =
  | { level: 'connection'; key: string; connectionId: string }
  | { level: 'schema'; key: string; connectionId: string; schema: string }
  | { level: 'table'; key: string; connectionId: string; schema: string; table: string }
  | { level: 'column'; key: string; connectionId: string; schema: string; table: string }

const LEVEL_DEPTH: Record<TreeLevel, number> = {
  connection: 0,
  schema: 1,
  table: 2,
  column: 3,
}

const visibleRows = computed<TreeRow[]>(() => {
  const rows: TreeRow[] = []
  for (const connection of visibleConnections.value) {
    rows.push({ level: 'connection', key: connection.id, connectionId: connection.id })
    if (!expandedConnections.value.has(connection.id) && !connectionHasHits(connection.id)) continue
    for (const schema of visibleSchemas(connection.id)) {
      const schemaRowKey = schemaKey(connection.id, schema.name)
      rows.push({ level: 'schema', key: schemaRowKey, connectionId: connection.id, schema: schema.name })
      if (!schemaRenderOpen(connection.id, schema.name)) continue
      for (const table of visibleTables(connection.id, schema.name)) {
        const tableRowKey = tableKey(connection.id, schema.name, table.name)
        rows.push({
          level: 'table',
          key: tableRowKey,
          connectionId: connection.id,
          schema: schema.name,
          table: table.name,
        })
        // Columns are neither hits nor paths — they hide under a query
        // and return with the expansion state on clear.
        if (queryActive.value || !expandedTables.value.has(tableRowKey)) continue
        for (const column of columnsByTable.value[tableRowKey] ?? []) {
          rows.push({
            level: 'column',
            key: columnKey(connection.id, schema.name, table.name, column.name),
            connectionId: connection.id,
            schema: schema.name,
            table: table.name,
          })
        }
      }
    }
  }
  return rows
})

/** The track ↑/↓ walk. During an active query it is the hit list,
 *  derived from the same filter model the render reads — the track and
 *  the tree cannot disagree. Without a query every rendered row
 *  walks. */
const walkRows = computed<TreeRow[]>(() => {
  const filtered = filterModel.value
  if (!filtered) return visibleRows.value
  const rows: TreeRow[] = []
  for (const [connectionId, entries] of filtered) {
    for (const entry of entries) {
      rows.push({
        level: 'schema',
        key: schemaKey(connectionId, entry.schema.name),
        connectionId,
        schema: entry.schema.name,
      })
      for (const table of entry.tables) {
        rows.push({
          level: 'table',
          key: tableKey(connectionId, entry.schema.name, table.name),
          connectionId,
          schema: entry.schema.name,
          table: table.name,
        })
      }
    }
  }
  return rows
})

/** 1-based position of the selection on the walk track, 0 when nothing
 *  is selected — the counter's left number. Reads the selection only:
 *  a computed cannot track DOM focus, so the Tab-landed fallback used
 *  by the walk itself does not apply here. */
const walkIndex = computed(() => {
  const selected = selectedNode.value
  if (!selected) return 0
  return walkRows.value.findIndex((row) => row.level === selected.level && row.key === selected.key) + 1
})

/** The row that owns the tree's single tab stop: the selected row while
 *  it renders, else the first row — nothing selected, or the selection
 *  hides inside a collapsed branch. */
const tabStopRow = computed<TreeRow | null>(() => {
  const index = cursorIndex()
  if (index !== -1) return visibleRows.value[index]
  return visibleRows.value[0] ?? null
})

function rowTabIndex(level: TreeLevel, key: string): number {
  const stop = tabStopRow.value
  return stop !== null && stop.level === level && stop.key === key ? 0 : -1
}

/** Row identity tag for DOM lookup. The level prefix keeps the four
 *  per-level key formats from ever colliding in one attribute. */
function dataRowKey(level: TreeLevel, key: string): string {
  return `${level}:${key}`
}

function rowElement(level: TreeLevel, key: string): HTMLElement | null {
  return (
    treeScroll.value?.querySelector<HTMLElement>(
      `[data-row-key="${CSS.escape(dataRowKey(level, key))}"]`,
    ) ?? null
  )
}

/** Move DOM focus to a row and bring it into view; the caller has
 *  already moved the selection. */
function focusRow(level: TreeLevel, key: string): void {
  const el = rowElement(level, key)
  el?.focus({ preventScroll: true })
  el?.scrollIntoView({ block: 'nearest' })
}

/** The selection's index within `track`; -1 when nothing on it is
 *  selected. With no selection at all, the row holding DOM focus
 *  counts — Tab can land on a row before anything is selected. */
function selectedRowIndex(track: TreeRow[]): number {
  const selected = selectedNode.value
  if (selected) {
    return track.findIndex((row) => row.level === selected.level && row.key === selected.key)
  }
  const focused = document.activeElement
  if (focused instanceof HTMLElement && treeScroll.value?.contains(focused)) {
    const key = focused.getAttribute('data-row-key')
    if (key) {
      return track.findIndex((row) => dataRowKey(row.level, row.key) === key)
    }
  }
  return -1
}

function cursorIndex(): number {
  return selectedRowIndex(visibleRows.value)
}

/** The selected row as a visible-rows entry, so the per-level actions
 *  read its identifiers instead of parsing the key. Null when the
 *  selection is unset or filtered out of the render. */
function cursorRow(): TreeRow | null {
  const index = cursorIndex()
  return index === -1 ? null : visibleRows.value[index]
}

/** ↑/↓ walk the track and take the selection with them — the keyboard
 *  twin of a click. With no selection on the track, ↓ starts at the
 *  first row and ↑ at the last; both ends clamp. Under a query the
 *  whole track is rendered (the filtered tree), so a walk is a plain
 *  select-focus-scroll. */
function moveCursor(delta: number): void {
  const track = walkRows.value
  if (track.length === 0) return
  const index = selectedRowIndex(track)
  const next =
    index === -1
      ? delta > 0
        ? 0
        : track.length - 1
      : Math.max(0, Math.min(track.length - 1, index + delta))
  const row = track[next]
  selectNode(row.level, row.key)
  focusRow(row.level, row.key)
}

/** →: expand a collapsed branch (the loaders fetch what is missing), or
 *  step into the first child of an expanded one. Leaf rows stay put. */
function expandCursorRow(): void {
  const row = cursorRow()
  if (!row || row.level === 'column') return
  const expanded =
    row.level === 'connection'
      ? expandedConnections.value.has(row.key)
      : row.level === 'schema'
        ? expandedSchemas.value.has(row.key)
        : expandedTables.value.has(row.key)
  if (!expanded) {
    if (row.level === 'connection') {
      const connection = connections.value.find((entry) => entry.id === row.connectionId)
      if (connection) void toggleConnection(connection)
    } else if (row.level === 'schema') {
      void toggleSchema(row.connectionId, row.schema)
    } else {
      void toggleTable(row.connectionId, row.schema, row.table)
    }
    return
  }
  // Expanded: step in only when a child follows on the walk track —
  // the same track moveCursor walks. During a query that track is
  // hits only; judging against the full render instead would step
  // toward rows moveCursor cannot reach.
  const index = selectedRowIndex(walkRows.value)
  const next = index === -1 ? undefined : walkRows.value[index + 1]
  if (next && LEVEL_DEPTH[next.level] > LEVEL_DEPTH[row.level]) moveCursor(1)
}

/** ←: collapse an expanded branch, or jump to the parent of a collapsed
 *  one (a connection row has no parent and stays put). */
function collapseCursorRow(): void {
  const row = cursorRow()
  if (!row || row.level === 'connection') return
  if (row.level === 'schema' && expandedSchemas.value.has(row.key)) {
    void toggleSchema(row.connectionId, row.schema)
    return
  }
  if (row.level === 'table' && expandedTables.value.has(row.key)) {
    void toggleTable(row.connectionId, row.schema, row.table)
    return
  }
  // Collapsed, or a column leaf: back to the parent row.
  const depth = LEVEL_DEPTH[row.level]
  const rows = visibleRows.value
  for (let i = cursorIndex() - 1; i >= 0; i--) {
    if (LEVEL_DEPTH[rows[i].level] < depth) {
      selectNode(rows[i].level, rows[i].key)
      focusRow(rows[i].level, rows[i].key)
      return
    }
  }
}

/** Enter mirrors the row's double-click: connection and schema rows
 *  toggle, a table row opens its data. Column rows have no double-click
 *  action — their copy lives in the right-click menu — so Enter only
 *  selects. The selection moves first, matching the click pair that
 *  precedes a double-click. */
function activateCursorRow(): void {
  const row = cursorRow()
  if (!row) return
  selectNode(row.level, row.key)
  focusRow(row.level, row.key)
  if (row.level === 'connection') {
    const connection = connections.value.find((entry) => entry.id === row.connectionId)
    if (connection) void toggleConnection(connection)
  } else if (row.level === 'schema') {
    void toggleSchema(row.connectionId, row.schema)
  } else if (row.level === 'table') {
    openTableFromTree(row.connectionId, row.schema, row.table)
  }
}

/** Opening a table ends the search's job — the filter leaves with it
 *  (a filter persisting behind an opened table reads as a broken
 *  tree). */
function openTableFromTree(
  connectionId: string,
  schemaName: string,
  tableName: string,
): void {
  pickedDuringSearch = false
  query.value = ''
  workspace.openTable(connectionId, schemaName, tableName)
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

/** Opening is the fetch gesture, whatever action triggered it — a
 *  toggle, a reveal, a restore. The schema list renders the rows; the
 *  instance-wide name list fills every table list; both land in one
 *  open. Expanding a schema while the list is still in flight
 *  self-heals through that schema's own fetch. Connection-level
 *  failures surface in the connection's status tone; a list failure
 *  alone announces through the toast — the connection opened fine, its
 *  name list did not arrive. */
async function openConnection(connection: ConnConfig): Promise<void> {
  const id = connection.id
  connectionStates.value[id] = { status: 'loading' }
  const namesPromise = fetchTableNames(id)
  namesPromise.catch(() => {}) // the failure surfaces at its own await below
  try {
    schemasByConnection.value[id] = sortSchemas(await fetchSchemas(id))
    connectionStates.value[id] = { status: 'online' }
  } catch (error) {
    connectionStates.value[id] = {
      status: 'error',
      message: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
    }
    return
  }
  try {
    applyTableNames(id, await namesPromise)
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  }
}

/** File the name list's entries per schema, replacing whatever stood:
 *  refresh counts on the replacement, and a schema fetched on its own
 *  while the list was in flight holds the same names anyway — one
 *  source. */
function applyTableNames(connectionId: string, names: TableName[]): void {
  const bySchema = new Map<string, TableMeta[]>()
  for (const entry of names) {
    let group = bySchema.get(entry.schema)
    if (!group) bySchema.set(entry.schema, (group = []))
    group.push({ schema: entry.schema, name: entry.name, kind: entry.kind, rows_est: 0 })
  }
  for (const schema of schemasByConnection.value[connectionId] ?? []) {
    tablesBySchema.value[schemaKey(connectionId, schema.name)] = bySchema.get(schema.name) ?? []
  }
}

/** Open semantics behind any gesture that lands on a connection:
 *  already-open connections no-op, unknown ids (a tab whose connection
 *  was deleted) stay closed. */
async function ensureOpened(connectionId: string): Promise<boolean> {
  if (schemasByConnection.value[connectionId]) return true
  const connection = connections.value.find((entry) => entry.id === connectionId)
  if (!connection) return false
  await openConnection(connection)
  return connectionStates.value[connectionId]?.status === 'online'
}

async function ensureTables(connectionId: string, schemaName: string): Promise<boolean> {
  const key = schemaKey(connectionId, schemaName)
  if (tablesBySchema.value[key]) return true
  loadingNodes.value.add(key)
  try {
    tablesBySchema.value[key] = await fetchTables(connectionId, schemaName)
    return true
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    return false
  } finally {
    loadingNodes.value.delete(key)
  }
}

async function ensureColumns(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<boolean> {
  const key = tableKey(connectionId, schemaName, tableName)
  if (columnsByTable.value[key]) return true
  loadingNodes.value.add(key)
  try {
    const [columns, foreignKeys] = await Promise.all([
      fetchColumns(connectionId, schemaName, tableName),
      fetchForeignKeys(connectionId, schemaName, tableName),
    ])
    columnsByTable.value[key] = columns
    foreignKeysByTable.value[key] = foreignKeys
    return true
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    return false
  } finally {
    loadingNodes.value.delete(key)
  }
}

async function toggleConnection(connection: ConnConfig): Promise<void> {
  // Under a query the render is pinned by the filter — structure
  // gestures would write expansion the render cannot show. They
  // resume on clear.
  if (queryActive.value) return
  const expanded = expandedConnections.value
  if (expanded.has(connection.id)) {
    expanded.delete(connection.id) // collapse is purely visual — the lists stay cached
    return
  }
  expanded.add(connection.id)
  await ensureOpened(connection.id)
}

/** A row whose child list is in hand and empty reads as a leaf: no
 *  chevron, nothing to expand. An absent list is unknown — the
 *  chevron stays so the expand (and its self-healing fetch) can run. */
function schemaHasChildren(connectionId: string, schemaName: string): boolean {
  const list = tablesBySchema.value[schemaKey(connectionId, schemaName)]
  return list === undefined || list.length > 0
}

function tableHasChildren(connectionId: string, schemaName: string, tableName: string): boolean {
  const list = columnsByTable.value[tableKey(connectionId, schemaName, tableName)]
  return list === undefined || list.length > 0
}

async function toggleSchema(connectionId: string, schemaName: string): Promise<void> {
  // Pinned under a query, like every structure gesture.
  if (queryActive.value) return
  const key = schemaKey(connectionId, schemaName)
  const expanded = expandedSchemas.value
  if (expanded.has(key)) {
    expanded.delete(key)
    return
  }
  expanded.add(key)
  // The name list usually filled this already; the per-schema fetch
  // only runs when it did not (still in flight, or it failed). A fetch
  // that comes back empty — or fails — closes the branch again: the
  // row reads as a leaf (empty) or shows its red icon (failed), and
  // re-expanding is the retry.
  if (!(await ensureTables(connectionId, schemaName)) || tablesBySchema.value[key].length === 0) {
    expanded.delete(key)
  }
}

async function toggleTable(
  connectionId: string,
  schemaName: string,
  tableName: string,
): Promise<void> {
  // Pinned under a query, like every structure gesture.
  if (queryActive.value) return
  const key = tableKey(connectionId, schemaName, tableName)
  const expanded = expandedTables.value
  if (expanded.has(key)) {
    expanded.delete(key)
    return
  }
  expanded.add(key)
  // Same close-on-empty / close-on-failure rule as the schema level:
  // re-expanding is the retry.
  if (
    !(await ensureColumns(connectionId, schemaName, tableName)) ||
    columnsByTable.value[key].length === 0
  ) {
    expanded.delete(key)
  }
}

/** Reveal a table in the tree: open its connection if needed (one
 *  gesture = one open), expand the levels on the way and scroll the
 *  row into view. Reveal implies seeing it — an active type-to-search
 *  filter clears first, or the row may be out of the render. */
async function revealTable(connectionId: string, schemaName: string, tableName: string): Promise<void> {
  // The tab reveal clears the query for its own purpose — it is not a
  // search clear, so no search-time reveal is owed.
  pickedDuringSearch = false
  query.value = ''
  expandedConnections.value.add(connectionId)
  if (!(await ensureOpened(connectionId))) return
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  if (!(await ensureTables(connectionId, schemaName))) return
  await nextTick()
  rowElement('table', tableKey(connectionId, schemaName, tableName))?.scrollIntoView({ block: 'center' })
}

/** Reveal a schema (a query tab carries no table): open its connection
 *  if needed, expand down to the schema level and scroll it into view. */
async function revealSchema(connectionId: string, schemaName: string): Promise<void> {
  pickedDuringSearch = false
  query.value = ''
  expandedConnections.value.add(connectionId)
  if (!(await ensureOpened(connectionId))) return
  expandedSchemas.value.add(schemaKey(connectionId, schemaName))
  await nextTick()
  rowElement('schema', schemaKey(connectionId, schemaName))?.scrollIntoView({ block: 'center' })
}

/** Refill the expansion sets from sessionStorage and reopen the
 *  restored connections — the shape comes back from storage, the name
 *  lists come back from the server (two queries per connection;
 *  browser refresh only). */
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
      .map((connection) => ensureOpened(connection.id)),
  )
  await Promise.all(tables.map(({ connectionId, schema, table }) => ensureColumns(connectionId, schema, table)))
}

defineExpose({
  reloadConnections: loadConnections,
  revealTable,
  resetConnection: dropConnectionState,
})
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

/** Refresh re-reads the schema list and the name list, replacing the
 *  cached values in place: the tree keeps its shape — expansion and
 *  selection ride through, old rows hold until the new lists land.
 *  Per-table columns and foreign keys die with the prefix match: the
 *  structure behind a surviving table may have changed. */
async function refreshConnectionFromMenu(): Promise<void> {
  const connection = connectionOfMenu()
  closeConnectionMenu()
  if (!connection) return
  const prefix = `${connection.id}:`
  for (const key of Object.keys(columnsByTable.value)) {
    if (key.startsWith(prefix)) delete columnsByTable.value[key]
  }
  for (const key of Object.keys(foreignKeysByTable.value)) {
    if (key.startsWith(prefix)) delete foreignKeysByTable.value[key]
  }
  clearMetadataCache()
  await openConnection(connection)
}

// --- schema menu: new query, copy name, in-place refresh ---
function copySchemaFromMenu(): void {
  const menu = schemaMenu.value
  if (menu) copyText(menu.schema)
  schemaMenu.value = null
}

/** Refresh re-pulls this schema's table list. The old list holds the
 *  rows until the fresh one lands — no blank-then-refill flicker — and
 *  a failure keeps the old list and announces through the toast. */
async function refreshSchemaFromMenu(): Promise<void> {
  const menu = schemaMenu.value
  schemaMenu.value = null
  if (!menu) return
  const key = schemaKey(menu.connectionId, menu.schema)
  loadingNodes.value.add(key)
  try {
    tablesBySchema.value[key] = await fetchTables(menu.connectionId, menu.schema)
    // The close-on-empty rule from the expand path applies here too: a
    // list that comes back empty turns the row into a leaf.
    if (tablesBySchema.value[key].length === 0) expandedSchemas.value.delete(key)
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    loadingNodes.value.delete(key)
  }
}

// Deletion is cascading (relations, ER layouts) — confirm first.
const deletingConnection = ref<ConnConfig | null>(null)

function askDeleteConnection(): void {
  deletingConnection.value = connectionOfMenu()
  closeConnectionMenu()
}

/** Drop every trace of a connection from the tree's state: caches,
 *  expansion, selection, probe status, and the session-storage shape
 *  (nothing may outlive the connection). The delete path and the edit
 *  path share it — an edited connection's cache is suspect wholesale,
 *  so it resets to gray and refetches on the next open. */
function dropConnectionState(connectionId: string): void {
  const prefix = `${connectionId}:`
  delete connectionStates.value[connectionId]
  delete schemasByConnection.value[connectionId]
  for (const key of Object.keys(tablesBySchema.value)) {
    if (key.startsWith(prefix)) delete tablesBySchema.value[key]
  }
  for (const key of Object.keys(columnsByTable.value)) {
    if (key.startsWith(prefix)) delete columnsByTable.value[key]
  }
  for (const key of Object.keys(foreignKeysByTable.value)) {
    if (key.startsWith(prefix)) delete foreignKeysByTable.value[key]
  }
  expandedConnections.value.delete(connectionId)
  for (const key of [...expandedSchemas.value]) {
    if (key.startsWith(prefix)) expandedSchemas.value.delete(key)
  }
  for (const key of [...expandedTables.value]) {
    if (key.startsWith(prefix)) expandedTables.value.delete(key)
  }
  // Child keys carry the id prefix; the connection row's own key is
  // the bare id — both die with the connection.
  if (
    selectedNode.value &&
    (selectedNode.value.key.startsWith(prefix) || selectedNode.value.key === connectionId)
  ) {
    selectedNode.value = null
  }
  // The watcher would persist on the next change anyway; writing now
  // keeps the storage from outliving the connection past an
  // uneventful close.
  persistExpansion()
}

async function confirmDeleteConnection(): Promise<void> {
  const target = deletingConnection.value
  deletingConnection.value = null
  if (!target) return
  try {
    await deleteConnection(target.id)
    dropConnectionState(target.id)
    await loadConnections()
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  }
}

// --- table context menu: open data / inspect (the dock) / copy name /
// refresh ---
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
  openTableFromTree(menu.connectionId, menu.schema, menu.table)
  tableMenu.value = null
}

function copyTableFromMenu(): void {
  const menu = tableMenu.value
  if (menu) copyText(menu.table)
  tableMenu.value = null
}

/** Refresh re-pulls this table's columns and foreign keys. The old
 *  lists hold the rows until the fresh ones land — no blank-then-
 *  refill flicker — and a failure keeps the old lists and announces
 *  through the toast. */
async function refreshTableFromMenu(): Promise<void> {
  const menu = tableMenu.value
  tableMenu.value = null
  if (!menu) return
  const key = tableKey(menu.connectionId, menu.schema, menu.table)
  invalidateColumns(menu.connectionId, menu.schema, menu.table)
  invalidateForeignKeys(menu.connectionId, menu.schema, menu.table)
  loadingNodes.value.add(key)
  try {
    const [columns, foreignKeys] = await Promise.all([
      fetchColumns(menu.connectionId, menu.schema, menu.table),
      fetchForeignKeys(menu.connectionId, menu.schema, menu.table),
    ])
    columnsByTable.value[key] = columns
    foreignKeysByTable.value[key] = foreignKeys
    // Same close-on-empty rule as the schema level.
    if (columns.length === 0) expandedTables.value.delete(key)
  } catch (error) {
    loadToast.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    loadingNodes.value.delete(key)
  }
}

// --- column menu: copy name ---
const columnMenu = ref<{
  x: number
  y: number
  connectionId: string
  schema: string
  table: string
  column: string
} | null>(null)

function onColumnContext(
  event: MouseEvent,
  connectionId: string,
  schemaName: string,
  tableName: string,
  columnName: string,
): void {
  selectNode('column', columnKey(connectionId, schemaName, tableName, columnName))
  columnMenu.value = {
    x: event.clientX,
    y: event.clientY,
    connectionId,
    schema: schemaName,
    table: tableName,
    column: columnName,
  }
}

function copyColumnFromMenu(): void {
  const menu = columnMenu.value
  if (menu) copyText(menu.column)
  columnMenu.value = null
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
      <!-- hit counter for the filtered walk: position / total -->
      <span
        v-if="query"
        aria-live="polite"
        class="shrink-0 text-3xs tabular-nums text-muted-foreground"
      >
        {{ walkIndex }}/{{ walkRows.length }}
      </span>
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
      tabindex="-1"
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
        <!-- the filtered render came up empty: say so instead of a
             silent blank tree (but not over the no-connections hint) -->
        <p
          v-if="query && walkRows.length === 0 && connections.length > 0"
          aria-live="polite"
          class="px-2 py-1 text-3xs text-muted-foreground"
        >
          {{ t('schemaTree.noMatches') }}
        </p>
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
            class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left"
            :class="isSelectedNode('connection', connection.id) ? 'bg-accent/80' : 'hover:bg-foreground/5'"
            :tabindex="rowTabIndex('connection', connection.id)"
            :data-row-key="dataRowKey('connection', connection.id)"
            :aria-expanded="expandedConnections.has(connection.id) || connectionHasHits(connection.id)"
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
              :class="queryActive ? 'pointer-events-none' : ''"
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
            <span
              class="truncate"
              :class="
                connectionOutsideScope(connection.id) ? 'text-muted-foreground' : 'font-medium'
              "
            >{{ connection.name }}</span>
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
            v-if="expandedConnections.has(connection.id) || connectionHasHits(connection.id)"
            role="group"
            class="ml-4"
          >
            <div v-for="schema in visibleSchemas(connection.id)" :key="schema.name" role="none">
              <button
                role="treeitem"
                class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left"
                :class="isSelectedNode('schema', schemaKey(connection.id, schema.name)) ? 'bg-accent/80' : 'hover:bg-foreground/5'"
                :tabindex="rowTabIndex('schema', schemaKey(connection.id, schema.name))"
                :data-row-key="dataRowKey('schema', schemaKey(connection.id, schema.name))"
                :data-schema-key="schemaKey(connection.id, schema.name)"
                :aria-expanded="schemaRenderOpen(connection.id, schema.name)"
                :aria-selected="isSelectedNode('schema', schemaKey(connection.id, schema.name))"
                @click="selectNode('schema', schemaKey(connection.id, schema.name))"
                @dblclick="toggleSchema(connection.id, schema.name)"
                @contextmenu.prevent="onSchemaContext($event, connection.id, schema.name)"
              >
                <span
                  v-if="schemaHasChildren(connection.id, schema.name)"
                  class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
                  :class="queryActive ? 'pointer-events-none' : ''"
                  @click.stop="toggleSchema(connection.id, schema.name)"
                  @dblclick.stop
                >
                  <ChevronRight
                    class="size-3 shrink-0 text-muted-foreground transition-transform group-hover:text-foreground"
                    :class="schemaRenderOpen(connection.id, schema.name) ? 'rotate-90' : ''"
                  />
                </span>
                <!-- known-empty keeps the slot for the shared row grid:
                     no glyph reads as "nothing below" -->
                <span v-else class="size-4 shrink-0"></span>
                <Loader2
                  v-if="loadingNodes.has(schemaKey(connection.id, schema.name))"
                  class="size-4 shrink-0 animate-spin text-muted-foreground"
                />
                <Database
                  v-else
                  class="size-4 shrink-0"
                  :class="schemaIconTone(connection.id, schema.name)"
                />
                <span
                  class="truncate"
                  :class="isSystemSchema(schema.name) ? 'text-muted-foreground' : 'font-medium'"
                >
                  <span
                    v-for="(part, i) in nameParts(schema.name)"
                    :key="i"
                    :class="part.hit ? 'search-hit' : ''"
                  >{{ part.text }}</span>
                </span>
              </button>

              <!-- tables -->
              <div
                v-if="schemaRenderOpen(connection.id, schema.name)"
                role="group"
                class="ml-4"
              >
                <div
                  v-for="table in visibleTables(connection.id, schema.name)"
                  :key="table.name"
                  role="none"
                >
                  <button
                    role="treeitem"
                    class="group flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left"
                    :class="tableRowClass(tableKey(connection.id, schema.name, table.name))"
                    :tabindex="rowTabIndex('table', tableKey(connection.id, schema.name, table.name))"
                    :data-row-key="dataRowKey('table', tableKey(connection.id, schema.name, table.name))"
                    :data-table-key="tableKey(connection.id, schema.name, table.name)"
                    :aria-expanded="!queryActive && expandedTables.has(tableKey(connection.id, schema.name, table.name))"
                    :aria-selected="
                      tableKey(connection.id, schema.name, table.name) === activeTableKey ||
                      isSelectedNode('table', tableKey(connection.id, schema.name, table.name))
                    "
                    :draggable="isRelationsScope()"
                    @click="selectNode('table', tableKey(connection.id, schema.name, table.name))"
                    @dblclick="openTableFromTree(connection.id, schema.name, table.name)"
                    @contextmenu.prevent="onTableContext($event, connection.id, schema.name, table.name)"
                    @dragstart="onDragStart(connection.id, schema.name, table.name, $event)"
                    @mouseenter="schedulePrefetch(connection.id, schema.name, table.name)"
                    @mouseleave="cancelPrefetch"
                  >
                    <!-- sole expansion trigger: keeps single-click free for
                         selection and double-click for opening data -->
                    <span
                      v-if="tableHasChildren(connection.id, schema.name, table.name)"
                      class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
                      :class="queryActive ? 'pointer-events-none' : ''"
                      @click.stop="toggleTable(connection.id, schema.name, table.name)"
                      @dblclick.stop
                    >
                      <ChevronRight
                        class="size-3 text-muted-foreground transition-transform group-hover:text-foreground"
                        :class="
                          !queryActive && expandedTables.has(tableKey(connection.id, schema.name, table.name))
                            ? 'rotate-90'
                            : ''
                        "
                      />
                    </span>
                    <span v-else class="size-4 shrink-0"></span>
                    <Loader2
                      v-if="loadingNodes.has(tableKey(connection.id, schema.name, table.name))"
                      class="size-4 shrink-0 animate-spin text-muted-foreground"
                    />
                    <TableIcon v-else class="size-4 shrink-0 text-primary" />
                    <span class="truncate">
                      <span
                        v-for="(part, i) in nameParts(table.name)"
                        :key="i"
                        :class="part.hit ? 'search-hit' : ''"
                      >{{ part.text }}</span>
                    </span>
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
                    v-if="!queryActive && expandedTables.has(tableKey(connection.id, schema.name, table.name))"
                    role="group"
                    class="ml-4"
                  >
                    <button
                      v-for="column in columnsByTable[tableKey(connection.id, schema.name, table.name)] ?? []"
                      :key="column.name"
                      role="treeitem"
                      class="flex h-6 w-full cursor-pointer items-center gap-1 rounded px-1.5 text-left"
                      :class="
                        isSelectedNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                          ? 'bg-accent/80'
                          : 'hover:bg-foreground/5'
                      "
                      :tabindex="
                        rowTabIndex('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      :data-row-key="
                        dataRowKey('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      :aria-selected="
                        isSelectedNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      :draggable="isRelationsScope()"
                      @click="
                        selectNode('column', columnKey(connection.id, schema.name, table.name, column.name))
                      "
                      @contextmenu.prevent="
                        onColumnContext($event, connection.id, schema.name, table.name, column.name)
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
                      <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                        <!-- an attribute marker (this column accepts
                             NULL), not the grid's value-null style —
                             full-tone gray holds the contrast floor -->
                        <span v-if="column.nullable" class="italic text-muted-foreground">NULL</span>
                        <span class="tabular-nums text-muted-foreground">{{ column.type }}</span>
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

    <!-- schema context menu: new query, copy name, in-place refresh -->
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
      <UiPopoverItem @click="copySchemaFromMenu">
        <Copy class="size-2.5 shrink-0" />
        {{ t('schemaMenu.copyName') }}
      </UiPopoverItem>
      <UiPopoverItem @click="refreshSchemaFromMenu">
        <RotateCw class="size-2.5 shrink-0" />
        {{ t('schemaMenu.refresh') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- connection context menu -->
    <UiPopoverMenu
      :open="!!connectionMenu"
      :x="connectionMenu?.x ?? 0"
      :y="connectionMenu?.y ?? 0"
      @close="connectionMenu = null"
    >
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
        <RotateCw class="size-2.5 shrink-0" />
        {{ t('connections.refresh') }}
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
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem @click="copyTableFromMenu">
        <Copy class="size-2.5 shrink-0" />
        {{ t('tableMenu.copyName') }}
      </UiPopoverItem>
      <UiPopoverItem @click="refreshTableFromMenu">
        <RotateCw class="size-2.5 shrink-0" />
        {{ t('tableMenu.refresh') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- column context menu: copy name -->
    <UiPopoverMenu
      :open="!!columnMenu"
      :x="columnMenu?.x ?? 0"
      :y="columnMenu?.y ?? 0"
      @close="columnMenu = null"
    >
      <UiPopoverItem @click="copyColumnFromMenu">
        <Copy class="size-2.5 shrink-0" />
        {{ t('columnMenu.copyName') }}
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
