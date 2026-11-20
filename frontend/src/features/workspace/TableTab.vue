<script setup lang="ts">
/**
 * One open table: assembles the filter bar, data grid, cell preview,
 * pagination footer and the endpoint-jump plumbing around the query
 * lifecycle (useTableQuery) — this component is the composition layer,
 * the pieces own their logic.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleOff,
  CircleStop,
  Columns3,
  Copy,
  FileOutput,
  EyeOff,
  FileSpreadsheet,
  Filter,
  FilterX,
  Loader2,
  PenLine,
  Pin,
  PinOff,
  Play,
  Table2,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
} from 'lucide-vue-next'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiToast from '@/components/ui/UiToast.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiSubmenuItem from '@/components/ui/UiSubmenuItem.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import DataTable from '@/components/data/DataTable.vue'
import type { SelectionScope } from '@/components/data/useCellInteraction'
import { reconcileOrder } from '@/components/data/columnSizing'
import { fetchColumns, type ColumnMeta } from '@/api/metadata'
import { useWorkspaceStore, type TableTab as TableTabInfo } from '@/stores/workspace'
import ColumnPanel from './ColumnPanel.vue'
import FilterBar from './FilterBar.vue'
import FKCellDialog from './FKCellDialog.vue'
import TableFooter from './TableFooter.vue'
import { useEndpointJump } from './useEndpointJump'
import { showPlannedNotice } from '@/lib/plannedNotice'
import { copyText } from '@/lib/clipboard'
import { exportFileName, type ExportFormat } from '@/lib/exportData'
import { exportFullSet } from '@/lib/exportRun'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import ExportDialog from '@/components/data/ExportDialog.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { useTableQuery } from './useTableQuery'
import { useTableEdit } from './useTableEdit'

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
  scrollEpoch,
  effectiveOrder,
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

const {
  fkColumns,
  jumpTargets,
  dialogTarget,
  openDialog,
  closeDialog,
  dialogOpenInTab,
} = useEndpointJump(() => props.tab)

// --- edit buffer: staged cells overlay the loaded rows; the grid
// renders the merged view and never sees the original set. ---
const columnIndexOf = (name: string): number =>
  result.value?.columns.findIndex((column) => column.name === name) ?? -1

// Composite-key tables are not editable (v1 contract); the metadata
// helper reports the first PK column, so verify it is the only one.
const editable = computed(
  () => !!primaryKey.value && columnsMeta.value.filter((column) => column.is_primary).length === 1,
)

// Header second line: only commented columns enter the map — the grid
// treats a miss as "type only".
const columnComments = computed(() => {
  const comments: Record<string, string> = {}
  for (const column of columnsMeta.value) {
    if (column.comment) comments[column.name] = column.comment
  }
  return comments
})

const edit = useTableEdit(() => ({
  connectionId: props.tab.connectionId,
  schema: props.tab.schema,
  table: props.tab.table,
  primaryKey: editable.value ? primaryKey.value : undefined,
  original: (row, column) => {
    const index = columnIndexOf(column)
    return index === -1 ? null : (result.value?.rows[row]?.[index] ?? null)
  },
}))

/** Rows with staged edits merged in; the untouched prefix shares arrays. */
const displayRows = computed(() => {
  const page = result.value
  if (!page || edit.buffer.value.size === 0) return page?.rows ?? []
  return page.rows.map((row, index) => {
    const cells = edit.buffer.value.get(index)
    if (!cells) return row
    const next = [...row]
    for (const [column, value] of cells) {
      const columnIndex = columnIndexOf(column)
      if (columnIndex >= 0) next[columnIndex] = value
    }
    return next
  })
})

const changedCells = computed(() => {
  const changed = new Set<string>()
  const page = result.value
  if (!page) return changed
  for (const [row, cells] of edit.buffer.value) {
    for (const column of cells.keys()) {
      const columnIndex = columnIndexOf(column)
      if (columnIndex >= 0) changed.add(`${row},${columnIndex}`)
    }
  }
  return changed
})

function onCellEdit(payload: { row: number; column: string; text: string }): void {
  edit.stageCell(payload.row, payload.column, emptyValue(payload.text, payload.column))
}

/** Clearing a cell means '' on string columns (the NOT NULL DEFAULT ''
 *  table convention makes NULL a constraint violation there) and NULL
 *  everywhere else, where '' is not representable. */
function emptyValue(text: string, column: string): string | null {
  if (text !== '') return text
  const type = result.value?.columns.find((c) => c.name === column)?.type ?? ''
  return type.toUpperCase().includes('CHAR') || type.toUpperCase().includes('TEXT') ? '' : null
}

async function onApply(): Promise<void> {
  // A refetch in place: the rows around the applied edits stay in view.
  if (await edit.apply()) load(false)
}

// The toast announces an apply failure; the footer keeps the durable
// readout after it fades.
const applyToast = ref(false)
watch(
  () => edit.applyError.value,
  (message) => {
    if (message) applyToast.value = true
  },
)

// A reload replaces the rows and drops staged edits (their row indices
// would point into the new set). User-initiated reloads confirm the
// loss first; the jump-injection path reloads directly — its intent is
// explicit — and the epoch watcher below still drops and notices.
const reloadGuard = ref<(() => void) | null>(null)

function guardReload(action: () => void): void {
  if (edit.pending.value.rows === 0) {
    action()
    return
  }
  reloadGuard.value = action
}

function proceedReload(): void {
  const action = reloadGuard.value
  reloadGuard.value = null
  edit.reset()
  action?.()
}

/** Commit the WHERE text and re-run from the top. */
function onFilterRun(text: string): void {
  guardReload(() => {
    whereText.value = text
    load()
  })
}

// The run/clear buttons live in the action row but drive the filter
// bar's internal draft through its exposed handles.
const filterBarEl = ref<InstanceType<typeof FilterBar> | null>(null)

// Tab-strip mirror: this tab's busy/dirty status lives in the store so
// the strip can signal it while another tab is active.
watch(
  [loading, edit.applying, () => edit.pending.value.rows],
  () => {
    workspace.setTabStatus(props.tab.id, {
      busy: loading.value || edit.applying.value,
      pending: edit.pending.value.rows,
    })
  },
  { immediate: true },
)
// Closing the tab (after the discard confirm) kills its in-flight
// work: the load (and its COUNT sidecar) cancels, an applying
// transaction rolls back server-side.
onBeforeUnmount(() => {
  workspace.clearTabStatus(props.tab.id)
  if (edit.applying.value) void edit.cancelApply()
  else if (loading.value) void cancelLoad()
})

// A replacing load invalidates the focused-cell mirror in the bottom
// dock — the projected cell belongs to a result set about to disappear.
watch(loading, (busy) => {
  if (busy) workspace.previewCell = null
})

// Preview-panel wiring: the grid's live projection lands in the dock
// tagged with this tab; edits made in the dock come back through the
// store channel and stage into the same buffer as grid edits (spec:
// both ends write one buffer, committing on blur).
function onCellFocus(
  cell: { row: number; column: string; type: string; value: unknown; editable?: boolean } | null,
): void {
  workspace.previewCell = cell ? { ...cell, tabId: props.tab.id } : null
}

watch(
  () => workspace.previewEdit,
  (request) => {
    if (!request || request.tabId !== props.tab.id) return
    workspace.previewEdit = null
    edit.stageCell(request.row, request.column, emptyValue(request.text, request.column))
  },
)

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

// Header sort: explicit directions from the header arrows and the
// header menu; one column at a time, every change re-runs from the top.
const sort = computed(() => {
  const first = orderTerms.value[0]
  return first ? { column: first.column, dir: first.dir } : null
})

function onSortToggle(column: string, dir: 'asc' | 'desc'): void {
  guardReload(() => {
    orderTerms.value = [{ column, dir }]
    load()
  })
}

function clearSort(): void {
  guardReload(() => {
    orderTerms.value = []
    load()
  })
}

/** The menu column's current radio state: asc / desc / null (= none). */
function sortDirOf(column: string | undefined): 'asc' | 'desc' | null {
  const current = sort.value
  if (!current || current.column !== column) return null
  return current.dir
}

// Sort segment: the three states in one row of content-width pills —
// the row spans the menu without stretching the pills. The active
// state highlights, including "none": the segment always shows where
// the column stands.
const sortOptions = computed(() => [
  {
    dir: 'asc' as const,
    icon: ArrowUp,
    short: t('headerMenu.sortAsc'),
    label: t('headerMenu.sortAsc'),
  },
  {
    dir: 'desc' as const,
    icon: ArrowDown,
    short: t('headerMenu.sortDesc'),
    label: t('headerMenu.sortDesc'),
  },
  { dir: null, icon: X, short: t('headerMenu.sortNone'), label: t('headerMenu.removeSort') },
])

function pickSort(dir: 'asc' | 'desc' | null): void {
  if (dir) onSortToggle(headerMenu.value?.column ?? '', dir)
  else clearSort()
  headerMenu.value = null
}

/** The column panel's sort cycle — the header's three states in one
 *  click: none → asc → desc → none. */
function onPanelSort(column: string): void {
  const current = sortDirOf(column)
  if (current === null) onSortToggle(column, 'asc')
  else if (current === 'asc') onSortToggle(column, 'desc')
  else clearSort()
}

/** A panel-row click jumps to the column; a hidden one reappears on
 *  the way (un-hiding has no edit guard — only hiding discards). */
function onPanelLocate(name: string): void {
  if (hiddenColumns.value.has(name)) {
    const next = new Set(hiddenColumns.value)
    next.delete(name)
    hiddenColumns.value = next
  }
  dataTableEl.value?.revealColumn(name)
}

/** A panel-row right-click reuses the header's column menu verbatim —
 *  its actions all read headerMenu.column, so this is just another
 *  way to open it. */
function onPanelMenu(payload: { x: number; y: number; name: string }): void {
  headerMenu.value = { x: payload.x, y: payload.y, column: payload.name, fromPanel: true }
}

// --- header menu: acts on the right-clicked column (selection is the
// menu's object). Real actions sort/hide/copy; the editing-era entries
// stay visible-but-muted shells. Data-level verbs (fill, filter)
// stay header-only — the column panel is a management surface. ---
const headerMenu = ref<{ x: number; y: number; column: string; fromPanel?: boolean } | null>(null)

function onHeaderMenu(payload: { x: number; y: number; column: string }): void {
  headerMenu.value = { ...payload, fromPanel: false }
}

function hideColumn(name: string): void {
  headerMenu.value = null
  requestHide(name)
}

// The header's type and comment lines are grid-wide view preferences;
// their entry lives in the column panel's set-level buttons.

async function copyColumnName(name: string): Promise<void> {
  await navigator.clipboard.writeText(name)
  headerMenu.value = null
}

// --- toolbar action group (placement grammar: panel-level actions
// live at the row's end — refresh, export, column visibility). ---
const exportMenu = ref<{ x: number; y: number } | null>(null)
const hiddenColumns = ref<Set<string>>(new Set())

/** Pinned column names — a set, wherever the column sits in the table
 *  (a pin pulls its column to the pane, it never freezes a prefix).
 *  View state like the widths, owned here and handed to the grid. */
const pinnedColumns = ref<Set<string>>(new Set())

/** The user's arranged column order (names), null for the table's
 *  own — dragged in the column panel. View state like the pins:
 *  owned here, applied as a display permutation on the grid. */
const columnOrder = ref<string[] | null>(null)

// A metadata turn (refresh, schema change) reconciles the stored
// order: dropped names leave, new columns join in table order.
watch(columnsMeta, (columns) => {
  columnOrder.value = reconcileOrder(columnOrder.value, columns)
})

/** A dragged panel row landed: splice into a fresh array — the
 *  replace must change the reference, or downstream watchers (the
 *  grid's move animation) see the same value and stay quiet. */
function onPanelReorder(name: string, before: string | null): void {
  const base = [...(columnOrder.value ?? columnsMeta.value.map((column) => column.name))]
  const from = base.indexOf(name)
  if (from < 0) return
  base.splice(from, 1)
  const to = before != null ? base.indexOf(before) : base.length
  if (to < 0) base.push(name)
  else base.splice(to, 0, name)
  columnOrder.value = base
}

// Wide-table work loses the primary key first: every table starts with
// its PK pinned, position irrelevant (pinning extracts the column).
// One explicit choice per tab wins for its lifetime over this default.
let pinChosen = false
watch(
  () => result.value?.columns,
  (columns) => {
    if (pinChosen || !columns?.length || !primaryKey.value) return
    if (columns.some((column) => column.name === primaryKey.value)) {
      pinnedColumns.value = new Set([primaryKey.value])
    }
  },
)

/** Pin one column in or out — the one verb behind every entry point
 *  (menu item, panel button). */
function togglePin(name: string): void {
  pinChosen = true
  const next = new Set(pinnedColumns.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  pinnedColumns.value = next
}

/** The menu's single freeze entry reflects the clicked column's own
 *  state — pin it / unpin it, no separate unfreeze verb. */
const menuColumnPinned = computed(() =>
  pinnedColumns.value.has(headerMenu.value?.column ?? ''),
)

/** Anchor the export menu under the button, right edges aligned — the
 *  button lives at the row's right corner, so the menu drops straight
 *  down instead of flying left. */
const EXPORT_MENU_WIDTH = 130

function onExportClick(event: MouseEvent): void {
  if (exportMenu.value) {
    exportMenu.value = null
    return
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  exportMenu.value = { x: Math.max(rect.right - EXPORT_MENU_WIDTH, 8), y: rect.bottom + 6 }
}

/** Export. Quick items export the full match set (current WHERE +
 *  order); the advanced entry opens the wizard window. */
const exportNotice = ref<{ message: string; tone: 'attention' | 'success' } | null>(null)
const exporting = ref(false)
const exportWizard = ref(false)

// Quick items wait for the count sidecar — the total is the promised
// scope of the export; it lands shortly after the first page.
const exportAllDisabled = computed(() => result.value?.total === undefined)

/** The loaded page as the wizard's loaded-scope source. */
const loadedExportContext = computed(() => {
  const page = result.value
  if (!page) return null
  return { columns: page.columns.map((column) => column.name), rows: page.rows }
})

async function exportAll(format: ExportFormat): Promise<void> {
  exportMenu.value = null
  if (exporting.value) return
  exporting.value = true
  try {
    const outcome = await exportFullSet(
      {
        conn_id: props.tab.connectionId,
        schema: props.tab.schema,
        table: props.tab.table,
        where: whereText.value || undefined,
        order: effectiveOrder(),
        filename: exportFileName(props.tab.schema, props.tab.table, format),
      },
      format,
    )
    // Desktop saves land in a chosen folder — the toast carries the
    // count and path; browser downloads show their own completion UI.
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
  } finally {
    exporting.value = false
  }
}

// Column visibility rides a right-edge panel at the table's full
// height (ColumnPanel); changes are seen live on the grid next to it.
const columnsPanel = ref(false)
const dataTableEl = useTemplateRef<InstanceType<typeof DataTable>>('dataTableEl')

function onColumnsClick(): void {
  columnsPanel.value = !columnsPanel.value
}

/** Eye toggle from the panel: showing is direct; hiding rides the
 *  staged-edit guard (same path as the header menu's hide). */
function onPanelToggle(name: string): void {
  if (hiddenColumns.value.has(name)) {
    const next = new Set(hiddenColumns.value)
    next.delete(name)
    hiddenColumns.value = next
    return
  }
  requestHide(name)
}

/** Every column back — the reset the per-column eyes make frequent. */
function onPanelShowAll(): void {
  hiddenColumns.value = new Set()
}

/** Hide every column; ones carrying staged edits stay visible —
 *  hiding them would discard the edits invisibly. */
function onPanelHideAll(): void {
  const names = result.value?.columns.map((column) => column.name) ?? []
  const next = new Set<string>()
  for (const name of names) {
    if (edit.columnPending(name) === 0) next.add(name)
  }
  hiddenColumns.value = next
}

/** The panel's one set-level button, both directions. */
function onPanelToggleAll(): void {
  const anyVisible = (result.value?.columns ?? []).some(
    (column) => !hiddenColumns.value.has(column.name),
  )
  if (anyVisible) onPanelHideAll()
  else onPanelShowAll()
}

// --- hide guard: staged edits on a hidden column would apply
// invisibly — hide discards them, after a confirm. ---
const hideGuard = ref<string | null>(null)

function requestHide(name: string): void {
  if (edit.columnPending(name) > 0) {
    hideGuard.value = name
    return
  }
  doHideColumn(name)
}

function doHideColumn(name: string): void {
  hideGuard.value = null
  edit.unstageColumn(name)
  const next = new Set(hiddenColumns.value)
  next.add(name)
  hiddenColumns.value = next
}

// --- cell context menu: real staging actions plus shells that
// surface the planned notice until they land. ---
const cellMenu = ref<{
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
} | null>(null)

/** The staging actions' target set: the spanning selection kept by an
 *  in-range right-click, else the clicked cell alone. An empty set
 *  hides its action; copy, relation jumps and filters stay
 *  clicked-cell — they read one value. */
const menuScope = computed(() => {
  const menu = cellMenu.value
  if (!menu) {
    return { nullCells: [], stagedCells: [], deletableRows: [], stagedRows: [] }
  }
  const buffer = edit.buffer.value
  const deleted = edit.deletedRows.value
  // The scope's cells come as data indexes in display order (pins
  // reorder; the list, not an interval, is the selection's truth).
  const scope = menu.selection
  if (!scope) {
    return {
      nullCells:
        menu.column !== primaryKey.value && !deleted.has(menu.row)
          ? [{ row: menu.row, column: menu.column }]
          : [],
      stagedCells: buffer.get(menu.row)?.has(menu.column)
        ? [{ row: menu.row, column: menu.column }]
        : [],
      deletableRows: deleted.has(menu.row) ? [] : [menu.row],
      stagedRows: deleted.has(menu.row) ? [menu.row] : [],
    }
  }
  const columns = result.value?.columns ?? []
  const nullCells: Array<{ row: number; column: string }> = []
  const stagedCells: Array<{ row: number; column: string }> = []
  for (const cell of scope.cells) {
    const column = columns[cell.column]?.name
    // PK cells are uneditable by contract; deleted rows carry no
    // staged cells, so their buffer probe misses on its own
    if (!column || column === primaryKey.value) continue
    if (!deleted.has(cell.row)) nullCells.push({ row: cell.row, column })
    if (buffer.get(cell.row)?.has(column)) stagedCells.push({ row: cell.row, column })
  }
  const deletableRows: number[] = []
  const stagedRows: number[] = []
  for (const row of scope.rows) {
    if (deleted.has(row)) stagedRows.push(row)
    else deletableRows.push(row)
  }
  return { nullCells, stagedCells, deletableRows, stagedRows }
})

/** Plural label once the scope holds more than one target. */
function scopeLabel(count: number, one: string, many: string): string {
  return count > 1 ? t(many, { count }) : t(one)
}

/** Explicit NULL entry (Navicat-style): typing can only clear to ''
 *  or NULL by the column-type rule; NULL-as-data goes through here. */
function setCellNull(): void {
  if (menuScope.value) edit.stageNulls(menuScope.value.nullCells)
  cellMenu.value = null
}

/** Drop the scope cells' staged edits; only offered where one exists. */
function undoCellEdit(): void {
  if (menuScope.value) edit.unstageCells(menuScope.value.stagedCells)
  cellMenu.value = null
}

/** The Delete key and the menu entries share the staging primitives.
 *  The key batch-stages a spanning selection (idempotent — the menu's
 *  undo-delete is the way back), toggles a single row. */
function onRowDelete({ row, selection }: { row: number; selection: SelectionScope | null }): void {
  if (selection && selection.rows.length > 1) {
    edit.stageDeletes(selection.rows)
    return
  }
  if (edit.deletedRows.value.has(row)) edit.unstageDelete(row)
  else edit.stageDelete(row)
}

function deleteMenuRows(): void {
  if (menuScope.value) edit.stageDeletes(menuScope.value.deletableRows)
  cellMenu.value = null
}

function undeleteMenuRows(): void {
  if (menuScope.value) edit.unstageDeletes(menuScope.value.stagedRows)
  cellMenu.value = null
}

// TODO(phase-4): implement the copy and filter actions — the entries
// below are shells grouped into submenus until they land.
const cellMenuGroups = [
  {
    key: 'copy',
    items: ['copyValue', 'copyRowCsv'] as const,
    icons: { copyValue: Copy, copyRowCsv: FileSpreadsheet } as const,
  },
  {
    key: 'filter',
    items: ['filterByValue', 'filterNull'] as const,
    icons: { filterByValue: Filter, filterNull: FilterX } as const,
  },
]

function onPlainCellMenu(
  payload: {
    x: number
    y: number
    row: number
    column: string
    value: unknown
    selectionText: string | null
    selection: SelectionScope | null
  },
): void {
  cellMenu.value = payload
}

/** Copy the spanning selection as TSV — the menu's discoverable path
 *  for the range copy; Ctrl+C on the grid is the fast one. */
function copySelection(): void {
  const target = cellMenu.value
  if (target?.selectionText) copyText(target.selectionText)
  cellMenu.value = null
}

// Relation jumps lead the menu: one target goes straight in, 2+ fold
// into a submenu so the top level never grows with the graph.
const cellJumpTargets = computed(() =>
  cellMenu.value ? jumpTargets(cellMenu.value.column, cellMenu.value.value) : [],
)

/** Menu pick: close the menu, preview the target in the dialog. */
function jumpToTarget(target: (typeof cellJumpTargets.value)[number]): void {
  cellMenu.value = null
  openDialog(target)
}

// --- column fill: one value staged into every loaded row of a column
// (the header menu's edit entry). While a fill is pending the loaded
// range is frozen — appending rows would mix filled and unfilled rows
// under one column. ---
const fillMenu = ref<{ x: number; y: number; column: string } | null>(null)
const fillValue = ref('')
// Component ref: the underlying element rides its exposed inputEl.
const fillInput = useTemplateRef<InstanceType<typeof UiInput>>('fillInput')
const fillEditMenu = ref<{ x: number; y: number } | null>(null)
const filledColumns = ref<Set<string>>(new Set())

const loadedCount = computed(() => result.value?.rows.length ?? 0)

function openFillMenu(column: string): void {
  const anchor = headerMenu.value
  headerMenu.value = null
  if (!anchor) return
  fillValue.value = ''
  fillMenu.value = { x: anchor.x, y: anchor.y, column }
  // The popover mounts invisible until it measures itself; focusing
  // before that silently fails (hidden elements refuse focus), so
  // wait a frame past the mount flush.
  void nextTick(() =>
    requestAnimationFrame(() => {
      fillInput.value?.inputEl?.focus()
      fillInput.value?.inputEl?.select()
    }),
  )
}

function applyFill(): void {
  const column = fillMenu.value?.column
  if (!column || loadedCount.value === 0) return
  edit.stageColumn(column, emptyValue(fillValue.value, column), loadedCount.value)
  filledColumns.value = new Set(filledColumns.value).add(column)
  fillMenu.value = null
}

/** Typed entry (column selected, keystroke): the stroke is the fill
 *  editor's first character, caret at its end. Open menus mean the
 *  user's keyboard belongs elsewhere. */
function onColumnFill(payload: { key: string; column: string; x: number; y: number }): void {
  if (headerMenu.value || cellMenu.value || exportMenu.value || fillMenu.value) return
  if (payload.column === primaryKey.value) return
  fillValue.value = payload.key
  fillMenu.value = { x: payload.x, y: payload.y, column: payload.column }
  void nextTick(() =>
    requestAnimationFrame(() => {
      const input = fillInput.value?.inputEl
      if (!input) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }),
  )
}

// Rows dropped by a replacing load, for the footer notice; a fresh
// stage clears it (the watch below).
const droppedRows = ref(0)

// The buffer emptying (revert, successful apply) ends the freeze and
// the header badges. Pending rows, not buffer size: a staged delete
// must also clear the dropped-rows notice and keep the freeze honest.
watch(
  () => edit.pending.value.rows,
  (rows) => {
    if (rows === 0) filledColumns.value = new Set()
    else droppedRows.value = 0
  },
)

// A replacing load swaps the row array under row-index-keyed edits:
// staged indices would merge onto (and apply against) the new rows,
// so the buffer drops — with the notice above when something was lost.
// Appends never bump the epoch, and apply() empties the buffer before
// its reload, so neither path shows the notice.
watch(pageEpoch, () => {
  if (edit.pending.value.rows > 0) {
    droppedRows.value = edit.pending.value.rows
    edit.reset()
  } else {
    droppedRows.value = 0
  }
})

// The grid's infinite scroll is gated behind the freeze here — the
// query hook itself knows nothing about fills.
function onLoadMore(): void {
  if (filledColumns.value.size === 0) loadMore()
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
    <!-- filter row: the field alone; every action lives in the row
         right below it (Navicat placement — the completion popup may
         cover that row briefly, which is fine: acting on the buttons
         implies the popup is closed) -->
    <div class="flex shrink-0 items-center border-b border-border">
      <FilterBar
        ref="filterBarEl"
        class="min-w-0 flex-1"
        :text="whereText"
        :columns="columnsMeta"
        :relation-columns="fkColumns"
        @run="onFilterRun"
      />
    </div>

    <!-- action row: four groups in workflow order — query (fetch),
         view (adjust the result set), edit (the staged buffer),
         export (data leaving the app) — all left-aligned; a narrow
         window scrolls the row from the right end. The separators
         carry the grouping: query|view is whitespace (filter side vs
         data side), hairlines subdivide the data-side verbs. New
         buttons join a group; selection-scoped verbs stay in context
         menus. Every item holds its size — nothing appears on demand -->
    <div
      class="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border px-2 py-0.5"
      :class="loading ? 'relative z-30' : ''"
    >
      <!-- query group: Run is the tab's primary action; loading swaps
           it in place for Stop — the row is the only stop entry, the
           busy overlay stays read-only -->
      <div class="flex items-center gap-0.5">
        <UiButton
          v-if="!loading"
          variant="primary"
          size="sm"
          class="h-6"
          @click="filterBarEl?.run()"
        >
          <Play class="size-3" />
          {{ t('filter.run') }}
        </UiButton>
        <UiButton
          v-else
          variant="primary"
          size="sm"
          class="h-6"
          @click="cancelLoad"
        >
          <CircleStop class="size-3" />
          {{ t('workspace.stop') }}
        </UiButton>
      </div>

      <!-- view group: Run also doubles as refresh — with unchanged
           text it simply refetches, so the row carries no separate
           reload verb -->
      <div class="flex items-center gap-0.5">
        <!-- columns: always present, disabled without a result —
             appearing on demand would shift the row. Open state shows
             on the button; a hidden-count badge keeps hidden columns
             from being forgotten -->
        <UiButton
          variant="ghost"
          size="sm"
          class="h-6"
          :class="columnsPanel ? 'bg-foreground/5 text-foreground' : ''"
          :disabled="!result"
          @click="onColumnsClick"
        >
          <Columns3 class="size-3" />
          {{ t('toolbar.columns') }}
        </UiButton>
      </div>

      <div class="h-4 w-px shrink-0 bg-border" />

      <!-- edit group: always present, disabled while clean — appearing
           on demand would shift the row -->
      <div class="flex items-center gap-0.5">
        <UiButton
          variant="ghost"
          size="sm"
          class="h-6"
          :disabled="loading || edit.pending.value.rows === 0 || edit.applying.value"
          @click="edit.reset()"
        >
          <Undo2 class="size-3" />
          {{ t('edit.discard') }}
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          class="h-6"
          :disabled="loading || edit.pending.value.rows === 0 || edit.applying.value"
          @click="onApply"
        >
          <Loader2 v-if="edit.applying.value" class="size-3 animate-spin" />
          <Check v-else class="size-3" />
          {{ t('edit.apply') }}
        </UiButton>
      </div>

      <div class="h-4 w-px shrink-0 bg-border" />

      <!-- export: data leaving the app, not a view toggle on the
           result set -->
      <div class="flex items-center gap-0.5">
        <UiButton
          variant="ghost"
          size="sm"
          class="h-6"
          :disabled="loading"
          @mousedown.stop
          @click="onExportClick"
        >
          <FileOutput class="size-3" />
          {{ t('exportMenu.title') }}
        </UiButton>
        <UiPopoverMenu
          :open="!!exportMenu"
          :x="exportMenu?.x ?? 0"
          :y="exportMenu?.y ?? 0"
          @close="exportMenu = null"
        >
          <UiPopoverItem
            v-for="entry in [
              { key: 'csv', format: 'csv' },
              { key: 'json', format: 'json' },
            ]"
            :key="entry.key"
            :disabled="exportAllDisabled"
            @click="exportAll(entry.format as ExportFormat)"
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
          <UiPopoverItem @click="exportWizard = true; exportMenu = null">
            {{ t('exportMenu.advanced') }}
          </UiPopoverItem>
        </UiPopoverMenu>
      </div>
    </div>

    <div class="flex min-h-0 flex-1">
      <!-- column visibility panel: left edge, full table height —
           stays open while adjusting, never covers the grid -->
      <ColumnPanel
        v-if="columnsPanel && result"
        :columns="columnsMeta"
        :hidden-columns="[...hiddenColumns]"
        :pinned-columns="[...pinnedColumns]"
        :column-order="columnOrder"
        :relation-columns="fkColumns"
        :sort="sort"
        @locate="onPanelLocate"
        @sort="onPanelSort"
        @toggle="onPanelToggle"
        @toggle-all="onPanelToggleAll"
        @pin="togglePin"
        @reorder="onPanelReorder"
        @reset-order="columnOrder = null"
        @menu="onPanelMenu"
      />

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <DataTable
          v-if="result"
          ref="dataTableEl"
          :columns="result.columns"
          :rows="displayRows"
          :primary-key="primaryKey"
          :fk-columns="fkColumns"
          :sort="sort"
          :hidden-columns="[...hiddenColumns]"
          :pinned-columns="[...pinnedColumns]"
          :column-order="columnOrder"
          :data-epoch="pageEpoch"
          :scroll-reset-epoch="scrollEpoch"
          :editable="editable && !edit.applying.value"
          :changed-cells="changedCells"
          :deleted-rows="edit.deletedRows.value"
          :filled-columns="[...filledColumns]"
          :column-comments="columnComments"
          @cell-menu="onPlainCellMenu"
          @header-menu="onHeaderMenu"
          @cell-focus="onCellFocus"
          @cell-edit="onCellEdit"
          @column-fill="onColumnFill"
          @row-delete="onRowDelete"
          @load-more="onLoadMore"
        />
        <!-- user aborted: quiet state, not the red error panel -->
        <UiStatePanel
          v-else-if="cancelled"
          :message="t('workspace.cancelled')"
          :action-label="t('workspace.retry')"
          @action="guardReload(refresh)"
        />
        <!-- query failed: the grid's "why is there no content" state -->
        <UiStatePanel
          v-else-if="error"
          :icon="TriangleAlert"
          :message="error"
          tone="error"
          mono
          :action-label="t('workspace.retry')"
          @action="guardReload(refresh)"
        />
      </div>
    </div>

    <!-- status footer: stats + SQL; dirty bottom line + apply-failure
         readout while edits are staged -->
    <TableFooter
      v-if="result"
      :result="result"
      :appending="appending"
      :pending-rows="edit.pending.value.rows - edit.pending.value.deleted"
      :pending-deletes="edit.pending.value.deleted"
      :apply-error="edit.applyError.value"
      :dropped-rows="droppedRows"
      :apply-cancelled="edit.applyCancelled.value"
    />

    <!-- busy overlay: covers the whole tab (filter bar included — no
         re-running mid-query), not just the grid — any long task in
         this tab can raise it. The action row rides above it (z-30):
         Stop is the one live button there, every query verb is
         disabled while loading. The apply overlay below covers the
         row too — a transaction owns the tab exclusively -->
    <UiOverlay v-if="loading">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">
        {{ t('workspace.loading') }} · {{ (elapsedMs / 1000).toFixed(1) }}s
      </span>
    </UiOverlay>

    <!-- apply overlay: the transaction owns the tab exclusively — no
         edits mid-commit; Stop rolls the transaction back, the buffer
         survives. Never coexists with the loading overlay: onApply
         awaits the apply before reloading -->
    <UiOverlay v-if="edit.applying.value">
      <Loader2 class="size-4 animate-spin text-muted-foreground" />
      <span class="ml-2 text-xs text-muted-foreground">{{ t('edit.applying') }}</span>
      <button
        class="ml-3 flex h-6 cursor-pointer items-center gap-1 rounded border border-border px-2 text-xs text-muted-foreground hover:border-error/50 hover:bg-error/10 hover:text-error"
        @click="edit.cancelApply"
      >
        <CircleStop class="size-3" />
        <span>{{ t('workspace.stop') }}</span>
      </button>
    </UiOverlay>

    <!-- cell context menu: relation jumps lead, staging actions follow,
         the planned copy/filter groups fold into submenus. A spanning
         selection (kept by the in-range right-click) adds its copy
         entry at the top and widens every staging action to it. -->
    <UiPopoverMenu
      :open="!!cellMenu"
      :x="cellMenu?.x ?? 0"
      :y="cellMenu?.y ?? 0"
      @close="cellMenu = null"
    >
      <UiPopoverItem v-if="cellMenu?.selectionText" @click="copySelection">
        <Copy class="size-3 shrink-0" />
        {{ t('cellMenu.copySelection') }}
      </UiPopoverItem>
      <div
        v-if="cellMenu?.selectionText && (cellJumpTargets.length || editable)"
        class="mx-1.5 my-0.5 border-t border-border"
      />
      <UiSubmenuItem v-if="cellJumpTargets.length">
        <Table2 class="size-3 shrink-0" />
        {{ t('cellMenu.related') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ cellJumpTargets.length }}
        </span>
        <template #submenu>
          <UiPopoverItem
            v-for="target in cellJumpTargets"
            :key="target.label"
            mono
            @click="jumpToTarget(target)"
          >
            <Table2 class="size-3 shrink-0" />
            {{ target.label }}
          </UiPopoverItem>
        </template>
      </UiSubmenuItem>
      <div v-if="cellJumpTargets.length" class="mx-1.5 my-0.5 border-t border-border" />
      <!-- each staging action lists only where it applies; a mixed
           selection can offer delete and undo-delete side by side -->
      <UiPopoverItem v-if="editable && menuScope.stagedCells.length" @click="undoCellEdit">
        <Undo2 class="size-3 shrink-0" />
        {{ scopeLabel(menuScope.stagedCells.length, 'cellMenu.undo', 'cellMenu.undoChanges') }}
      </UiPopoverItem>
      <!-- set-NULL hides where no eligible cell exists (PK columns are
           uneditable, staged-deleted rows are owned by their delete);
           offering a doomed action is worse than omitting it -->
      <UiPopoverItem v-if="editable && menuScope.nullCells.length" @click="setCellNull">
        <CircleOff class="size-3 shrink-0" />
        {{ scopeLabel(menuScope.nullCells.length, 'cellMenu.setNull', 'cellMenu.setNulls') }}
      </UiPopoverItem>
      <UiPopoverItem v-if="editable && menuScope.stagedRows.length" @click="undeleteMenuRows">
        <Undo2 class="size-3 shrink-0" />
        {{ scopeLabel(menuScope.stagedRows.length, 'cellMenu.undeleteRow', 'cellMenu.undeleteRows') }}
      </UiPopoverItem>
      <UiPopoverItem v-if="editable && menuScope.deletableRows.length" @click="deleteMenuRows">
        <Trash2 class="size-3 shrink-0" />
        {{ scopeLabel(menuScope.deletableRows.length, 'cellMenu.deleteRow', 'cellMenu.deleteRows') }}
      </UiPopoverItem>
      <div v-if="editable" class="mx-1.5 my-0.5 border-t border-border" />
      <UiSubmenuItem v-for="group in cellMenuGroups" :key="group.key">
        <component :is="group.icons[group.items[0]]" class="size-3 shrink-0" />
        {{ t(`cellMenu.${group.key}`) }}
        <template #submenu>
          <UiPopoverItem
            v-for="item in group.items"
            :key="item"
            class="cursor-default text-muted-foreground/60"
            @click="showPlannedNotice()"
          >
            <component :is="group.icons[item]" class="size-3 shrink-0" />
            {{ t(`cellMenu.${item}`) }}
            <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ t('editorMenu.planned') }}
            </span>
          </UiPopoverItem>
        </template>
      </UiSubmenuItem>
    </UiPopoverMenu>

    <!-- header menu (right-clicked column): the sort segment first —
         one row, three states, the active one highlighted -->
    <UiPopoverMenu
      :open="!!headerMenu"
      :x="headerMenu?.x ?? 0"
      :y="headerMenu?.y ?? 0"
      @close="headerMenu = null"
    >
      <div class="mb-1 flex items-center justify-between">
        <button
          v-for="option in sortOptions"
          :key="option.label"
          :title="option.label"
          class="flex h-6 cursor-pointer items-center gap-1 rounded px-2 text-muted-foreground hover:bg-foreground/5"
          :class="sortDirOf(headerMenu?.column) === option.dir ? 'bg-primary/10 text-primary' : ''"
          @click="pickSort(option.dir)"
        >
          <component :is="option.icon" class="size-3" />
          <span>{{ option.short }}</span>
        </button>
      </div>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem @click="copyColumnName(headerMenu?.column ?? '')">
        <Copy class="size-3 shrink-0" />
        {{ t('headerMenu.copyName') }}
      </UiPopoverItem>
      <UiPopoverItem @click="hideColumn(headerMenu?.column ?? '')">
        <EyeOff class="size-3 shrink-0" />
        {{ t('headerMenu.hide') }}
      </UiPopoverItem>
      <UiPopoverItem
        @click="togglePin(headerMenu?.column ?? ''); headerMenu = null"
      >
        <component :is="menuColumnPinned ? PinOff : Pin" class="size-3 shrink-0" />
        {{ menuColumnPinned ? t('headerMenu.unfreeze') : t('headerMenu.freeze') }}
      </UiPopoverItem>
      <div class="mx-1.5 my-0.5 border-t border-border" />
      <UiPopoverItem
        v-if="!headerMenu?.fromPanel"
        class="cursor-default text-muted-foreground/60"
        @click="showPlannedNotice()"
      >
        <Filter class="size-3 shrink-0" />
        {{ t('headerMenu.filter') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('editorMenu.planned') }}
        </span>
      </UiPopoverItem>
      <UiPopoverItem
        v-if="editable && !headerMenu?.fromPanel && headerMenu?.column !== primaryKey"
        @click="openFillMenu(headerMenu?.column ?? '')"
      >
        <PenLine class="size-3 shrink-0" />
        {{ t('headerMenu.editColumn') }}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
          {{ t('headerMenu.fillLoaded', { count: loadedCount.toLocaleString() }) }}
        </span>
      </UiPopoverItem>
      <UiPopoverItem
        v-else
        class="cursor-default text-muted-foreground/60"
        :title="
          headerMenu?.column === primaryKey
            ? t('headerMenu.fillBlockedPk')
            : t('headerMenu.fillBlockedNoPk')
        "
      >
        <PenLine class="size-3 shrink-0" />
        {{ t('headerMenu.editColumn') }}
      </UiPopoverItem>
    </UiPopoverMenu>

    <!-- column fill: one value staged into every loaded row — a buffer
         batch, the database still knows nothing -->
    <UiPopoverMenu
      :open="!!fillMenu"
      :x="fillMenu?.x ?? 0"
      :y="fillMenu?.y ?? 0"
      @close="fillMenu = null"
    >
      <div class="w-72 p-2">
        <div class="mb-1.5 text-2xs text-muted-foreground">
          {{ t('headerMenu.fillTitle', { column: fillMenu?.column, count: loadedCount.toLocaleString() }) }}
        </div>
        <UiInput
          ref="fillInput"
          v-model="fillValue"
          mono
          spellcheck="false"
          :placeholder="t('headerMenu.fillPlaceholder')"
          @keydown.enter.prevent="applyFill"
          @keydown.esc="fillMenu = null"
          @contextmenu.prevent.stop="fillEditMenu = { x: $event.clientX, y: $event.clientY }"
        />
        <div class="mt-2 flex justify-end gap-1">
          <UiButton variant="ghost" size="sm" @click="fillMenu = null">
            {{ t('headerMenu.fillCancel') }}
          </UiButton>
          <UiButton size="sm" @click="applyFill">{{ t('headerMenu.fillWrite') }}</UiButton>
        </div>
      </div>
    </UiPopoverMenu>
    <UiEditMenu
      :input="fillInput?.inputEl ?? null"
      :open="!!fillEditMenu"
      :x="fillEditMenu?.x ?? 0"
      :y="fillEditMenu?.y ?? 0"
      @close="fillEditMenu = null"
    />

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

    <!-- reload guard: the pending reload waits for the discard answer -->
    <UiDialog
      v-if="reloadGuard"
      :title="t('edit.reloadConfirmTitle')"
      :dismissable="false"
      @close="reloadGuard = null"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{ t('edit.reloadConfirmBody', { rows: edit.pending.value.rows }) }}
        </p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="reloadGuard = null">
            {{ t('edit.cancel') }}
          </UiButton>
          <UiButton variant="danger" @click="proceedReload">
            {{ t('edit.reloadConfirmDiscard') }}
          </UiButton>
        </div>
      </div>
    </UiDialog>

    <!-- hide guard: edits on a hidden column would apply invisibly -->
    <UiDialog
      v-if="hideGuard"
      :title="t('edit.hideConfirmTitle')"
      :dismissable="false"
      @close="hideGuard = null"
    >
      <div class="space-y-3">
        <p class="text-xs">
          {{ t('edit.hideConfirmBody', { column: hideGuard, n: edit.columnPending(hideGuard) }) }}
        </p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="hideGuard = null">
            {{ t('edit.cancel') }}
          </UiButton>
          <UiButton variant="danger" @click="doHideColumn(hideGuard)">
            {{ t('edit.hideConfirmDiscard') }}
          </UiButton>
        </div>
      </div>
    </UiDialog>

    <!-- apply failure: transient announcement (footer keeps the record) -->
    <UiToast v-if="applyToast" :message="edit.applyError.value" @close="applyToast = false" />
    <!-- export completion / failure: the file's landing spot is its own
         durable record; this only announces the row count -->
    <UiToast
      v-if="exportNotice"
      :message="exportNotice.message"
      :tone="exportNotice.tone"
      @close="exportNotice = null"
    />

    <!-- advanced export: scope (all/loaded), format, encoding options -->
    <ExportDialog
      v-if="exportWizard"
      :connection-id="tab.connectionId"
      :schema="tab.schema"
      :table="tab.table"
      :where="whereText"
      :order="effectiveOrder()"
      :loaded="loadedExportContext"
      :total="result?.total"
      @notice="exportNotice = $event"
      @close="exportWizard = false"
    />
  </div>
</template>
