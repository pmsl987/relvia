<script setup lang="ts">
/**
 * Virtualized data grid: rows windowed by the viewport, header synced to
 * horizontal scroll. Dense by design (28px rows, mono cells, NULL in
 * italic gray) — the frozen design language for data surfaces. Column
 * widths default to a type heuristic; dragging a header cell's right
 * edge overrides it (double-click the edge to reset).
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp } from 'lucide-vue-next'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useSettingsStore } from '@/stores/settings'
import type { ResultColumn } from '@/api/query'
import {
  columnOffsets,
  columnWidth,
  MIN_COLUMN_WIDTH,
  ROW_HEIGHT,
  visibleColumnRange,
} from './columnSizing'

const { t } = useI18n()

const props = defineProps<{
  columns: ResultColumn[]
  rows: unknown[][]
  primaryKey?: string
  /** Columns that are relation endpoints (FK-style cells). */
  fkColumns?: string[]
  /** The active sort (single column; null = natural order). */
  sort?: { column: string; dir: 'asc' | 'desc' } | null
  /** Column names hidden from view; row data stays full-width. */
  hiddenColumns?: string[]
  /** Bumped by the host whenever the rows are replaced (not appended):
   *  coordinates into the old rows are stale from there on. */
  dataEpoch?: number
  /** Bumped only on a requery (new filter/sort): snap the viewport
   *  back to the top-left. A refetch of the same query bumps dataEpoch
   *  alone and keeps the scroll. */
  scrollResetEpoch?: number
  /** False on tables the host cannot edit (no single-column PK). */
  editable?: boolean
  /** Staged cells ("row,col") rendered with the unsaved marker. */
  changedCells?: Set<string>
  /** Rows staged for delete, rendered dimmed; the host owns the set. */
  deletedRows?: Set<number>
  /** Columns with a pending batch fill — header badge + frozen range. */
  filledColumns?: string[]
}>()

const emit = defineEmits<{
  /** Right-click on a cell — the host renders the cell menu (relation
   *  jumps included). `row` addresses the buffer for staging actions. */
  cellMenu: [payload: { x: number; y: number; row: number; column: string; value: unknown }]
  /** Right-click on a column header — the host renders the header menu. */
  headerMenu: [payload: { x: number; y: number; column: string; columnIndex: number }]
  /** Projection of the focused cell for the preview panel (null =
   *  none). Emitted on focus change AND while the value moves — the
   *  dock mirrors the cell live. `editable`/`row` let the host route
   *  preview-side edits back into its buffer. */
  cellFocus: [
    cell: { row: number; column: string; type: string; value: unknown; editable?: boolean } | null,
  ]
  /** A committed cell edit; the host maps empty text to '' or NULL by
   *  the column's type. */
  cellEdit: [payload: { row: number; column: string; text: string }]
  /** Typing with a column selected (Navicat-style fill entry): the
   *  host opens its fill flow anchored under the column header. */
  columnFill: [payload: { key: string; column: string; x: number; y: number }]
  /** Delete pressed with a cell focused and not editing; the host
   *  toggles the row's staged delete. */
  rowDelete: [payload: { row: number }]
  /** Scrolled near the bottom — the host appends the next page. */
  loadMore: []
}>()

const fkSet = computed(() => new Set(props.fkColumns ?? []))

// NULL rendering follows the user's preference; text and style are one
// contract (an "empty" NULL must not keep the italic gray telling it
// apart from an empty string).
const settings = useSettingsStore()

/** Every cell raises the same menu (staging, jumps, copy); the host
 *  decides what shows for the column. */
function onCellContext(
  event: MouseEvent,
  column: string,
  columnIndex: number,
  value: unknown,
  rowIndex: number,
): void {
  // The right-clicked cell is also the anchor: once the menu closes,
  // keyboard nav and the preview panel continue from it. Its actions
  // are single-cell, so any cell selection is spent.
  clearSelection()
  focusCell(rowIndex, columnIndex)
  emit('cellMenu', { x: event.clientX, y: event.clientY, row: rowIndex, column, value })
}

const viewport = ref<HTMLElement | null>(null)
const header = ref<HTMLElement | null>(null)

// Computed options: the row count changes with every page load, and the
// adapter only re-syncs when the options are reactive. Overscan covers
// the mount-after-paint gap: a wheel jump of N px renders N/28px of rows
// BEFORE the browser paints the new position — too small and the edges
// flash white.
const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.rows.length,
    getScrollElement: () => viewport.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })),
)

// Sometimes the initial window calculation runs before the layout or
// scroll state is final (fresh mount, KeepAlive re-attach), leaving a
// blank band that only the next scroll fixes — force one recalculation
// once everything has settled. Same entry point the adapter itself uses
// for options changes; a no-op when state was already correct.
onMounted(() => {
  viewportWidth.value = viewport.value?.clientWidth ?? 0
  widthObserver = new ResizeObserver(() => {
    viewportWidth.value = viewport.value?.clientWidth ?? 0
  })
  if (viewport.value) widthObserver.observe(viewport.value)
  requestAnimationFrame(() => virtualizer.value?._willUpdate())
  document.addEventListener('keydown', onColumnTypeKeydown)
  document.addEventListener('mouseup', onDragEnd)
})
// Deactivated instances stay alive (KeepAlive unmounts nothing), so
// document-level listening is armed only while activated; the repeated
// add is idempotent for the mount path.
onActivated(() => {
  virtualizer.value?._willUpdate()
  document.addEventListener('keydown', onColumnTypeKeydown)
  document.addEventListener('mouseup', onDragEnd)
})
onDeactivated(() => {
  document.removeEventListener('keydown', onColumnTypeKeydown)
  document.removeEventListener('mouseup', onDragEnd)
  dragArmed.value = false
  dragStarted.value = false
})

/** Manual width overrides per column name, set by header-edge drags. */
const widthOverrides = ref<Record<string, number>>({})

function effectiveWidth(column: ResultColumn): number {
  return widthOverrides.value[column.name] ?? columnWidth(column)
}

// --- column virtualization: only the viewport's slice of columns is in
// the DOM. The window recomputes from scrollLeft/viewportWidth, so the
// render cost stays flat no matter how wide the table is. Hidden
// columns leave the layout entirely; the row array stays untouched and
// every view keeps its index into the full column set. ---
const COLUMN_OVERSCAN = 2
const scrollLeft = ref(0)
const viewportWidth = ref(0)

const shownColumns = computed(() => {
  const hidden = new Set(props.hiddenColumns ?? [])
  const indexed: { column: ResultColumn; index: number }[] = []
  for (let index = 0; index < props.columns.length; index++) {
    if (!hidden.has(props.columns[index].name)) {
      indexed.push({ column: props.columns[index], index })
    }
  }
  return indexed
})

const columnWidths = computed(() => shownColumns.value.map(({ column }) => effectiveWidth(column)))
const offsets = computed(() => columnOffsets(columnWidths.value))
const totalWidth = computed(() => offsets.value[offsets.value.length - 1] ?? 0)

const visibleColumns = computed(() => {
  const { start, end } = visibleColumnRange(
    offsets.value,
    scrollLeft.value,
    viewportWidth.value,
    COLUMN_OVERSCAN,
  )
  const window = []
  for (let slot = start; slot < end; slot++) {
    const { column, index } = shownColumns.value[slot]
    window.push({ column, index, left: offsets.value[slot], width: columnWidths.value[slot] })
  }
  return window
})

let widthObserver: ResizeObserver | undefined

onBeforeUnmount(() => {
  widthObserver?.disconnect()
  document.removeEventListener('keydown', onColumnTypeKeydown)
  document.removeEventListener('mouseup', onDragEnd)
})

// Column resize drag. The body cursor is locked for the drag — see the
// WebView2 cursor workaround in App.vue, which skips flips while locked.
let resizeColumnName = ''
let resizeStartX = 0
let resizeStartWidth = 0

function beginResize(column: ResultColumn, event: MouseEvent): void {
  event.preventDefault()
  resizeColumnName = column.name
  resizeStartX = event.clientX
  resizeStartWidth = effectiveWidth(column)
  document.body.dataset.cursorLock = '1'
  document.body.style.cursor = 'col-resize'
  document.addEventListener('mousemove', onResizeMove)
  document.addEventListener('mouseup', endResize)
}

function onResizeMove(event: MouseEvent): void {
  if (!resizeColumnName) return
  widthOverrides.value[resizeColumnName] = Math.max(
    MIN_COLUMN_WIDTH,
    resizeStartWidth + event.clientX - resizeStartX,
  )
}

function endResize(): void {
  resizeColumnName = ''
  delete document.body.dataset.cursorLock
  document.body.style.cursor = ''
  document.removeEventListener('mousemove', onResizeMove)
  document.removeEventListener('mouseup', endResize)
}

function resetWidth(column: ResultColumn): void {
  delete widthOverrides.value[column.name]
}

onBeforeUnmount(endResize)

function onScroll(): void {
  const element = viewport.value
  if (!element) return
  scrollLeft.value = element.scrollLeft
  if (header.value) {
    header.value.style.transform = `translateX(${-element.scrollLeft}px)`
  }
  // Near-bottom sentinel: the host's loadMore is idempotent while a
  // load is in flight, so firing on every scroll event is safe.
  if (element.scrollHeight - element.scrollTop - element.clientHeight < ROW_HEIGHT * 15) {
    emit('loadMore')
  }
}

function isNullish(value: unknown): boolean {
  return value === null || value === undefined
}

function display(value: unknown): string {
  if (isNullish(value)) return settings.nullStyle === 'empty' ? '' : 'NULL'
  if (value === '') return ''
  return String(value)
}

/** Focus-mode cell text: NULL drops to empty — the caret must not sit
 *  inside a literal 'NULL' (typing would stage it); the NULL marker
 *  moves to the placeholder instead. */
function focusDisplay(value: unknown): string {
  return isNullish(value) ? '' : display(value)
}

// --- column selection: clicking a header selects the whole column —
// the editing vocabulary (select, then act) that batch column edits
// will build on. Sorting lives in the header context menu (a three-
// state segment: asc / desc / none), not on the plain click. ---
const selectedColumn = ref<number | null>(null)

// Column and cell selection are mutually exclusive (Excel parity): the
// last pick wins. Clearing the cell focus on column select is what
// routes typing to the column (the fill entry) instead of the cell
// editor.
function selectColumn(columnIndex: number): void {
  selectedColumn.value = columnIndex
  clearSelection()
  focusedCell.value = null
}

function onHeaderContext(event: MouseEvent, column: string, columnIndex: number): void {
  selectColumn(columnIndex)
  emit('headerMenu', { x: event.clientX, y: event.clientY, column, columnIndex })
}

// A cell focus supersedes the column selection: the finer-grained pick
// wins, same as Excel. Hiding the selected column clears it too — the
// highlight would otherwise point at nothing.
watch(
  () => props.hiddenColumns,
  (hidden) => {
    if (selectedColumn.value === null) return
    if (hidden && hidden.includes(props.columns[selectedColumn.value]?.name)) {
      selectedColumn.value = null
    }
  },
)

// --- cell focus: the single focused cell renders as an input covering
// the whole cell — caret sits at the end, text is selectable (Ctrl+A/C
// copies the full value, immune to the cell's truncate), long values
// scroll inside. Editing is blocked at beforeinput until the editing
// feature lands (readonly would hide the caret, which is the point of
// this state). Up/Down and Tab walk the grid; left/right stay with the
// caret. The edit entries (dblclick / F2 / Enter) stay reserved. ---
const focusedCell = ref<{ row: number; column: number } | null>(null)

// --- cell selection: a rectangular region spanned by an anchor and a
// moving extent (Excel semantics) — visual for now, batch operations
// build on it. A mouse drag spans it with the extent alone: the focus
// stays put on the press origin (the preview dock with it), only a
// click or a double-click moves the focus. Shift+arrows extend it
// with the keyboard, the extent riding the walked focus. Focus
// outranks it: any focus act — bare click, entering edit (dblclick /
// F2 / Enter / typing), navigation, Tab step, a column pick — clears
// it, and a data refresh clears it with the focus. ---
const selectionAnchor = ref<{ row: number; column: number } | null>(null)
const selectionExtent = ref<{ row: number; column: number } | null>(null)

/** Drop the selection (anchor and extent together). */
function clearSelection(): void {
  selectionAnchor.value = null
  selectionExtent.value = null
}

// True between a cell press and its release — only a press that
// started on a plain cell (not the focused input) arms the drag.
// The drag starts only past the dead zone AND past the delay window
// (or on a wide swipe): a quick click twitches 5–15px well within
// 120ms, and with 28px rows that crosses into a neighboring cell —
// reading it as a drag left selections the user never made.
const DRAG_DEAD_ZONE_PX = 4
const DRAG_SWIPE_PX = 16
const DRAG_DELAY_MS = 120
const dragStart = { x: 0, y: 0, t: 0 }
const dragArmed = ref(false)
const dragStarted = ref(false)

const selectedRange = computed(() => {
  const anchor = selectionAnchor.value
  const extent = selectionExtent.value
  if (!anchor || !extent) return null
  if (anchor.row === extent.row && anchor.column === extent.column) return null
  return {
    r1: Math.min(anchor.row, extent.row),
    r2: Math.max(anchor.row, extent.row),
    c1: Math.min(anchor.column, extent.column),
    c2: Math.max(anchor.column, extent.column),
  }
})

/** Selection tint yields to the data states (staged change, staged
 *  delete) — they carry information the tint would bury. */
function selectionTint(row: number, column: number): string {
  const range = selectedRange.value
  if (!range) return ''
  if (row < range.r1 || row > range.r2 || column < range.c1 || column > range.c2) return ''
  if (props.changedCells?.has(`${row},${column}`)) return ''
  if (props.deletedRows?.has(row)) return ''
  return 'bg-primary/10'
}

/** Keyboard extension, two steps around the focus move: the anchor is
 *  ensured from the pre-move focus, the extent lands on the
 *  post-move focus. */
function ensureSelectionAnchor(): void {
  if (!selectionAnchor.value && focusedCell.value) {
    selectionAnchor.value = { ...focusedCell.value }
  }
}

function extendSelectionToFocus(): void {
  if (focusedCell.value) selectionExtent.value = { ...focusedCell.value }
}

// --- editing: the focused cell can flip into edit mode (dblclick
//  selects all / F2 / Enter / typing inserts at the caret). The grid
//  stays the navigator: Enter commits and steps down, Tab commits and
//  steps right, Esc reverts the cell and drops back to focus mode. ---
const editing = ref(false)
const composing = ref(false)

// The edit session's local state. The draft is the single source the
// input is bound to while editing — binding the cell's stored value
// instead would re-apply it on every mid-typing re-render and wipe
// the keystroke that caused the render (the "first char vanishes"
// trap of controlled inputs). Divergence is measured against the
// baseline: the changed-state ring tracks "actually edited", not
// "edit mode entered" (F2 alone alters nothing).
const editDraft = ref('')
const editBaseline = ref('')
const editDiverged = ref(false)

function editingInput(): HTMLInputElement | null {
  const cell = focusedCell.value
  if (!cell) return null
  return (
    viewport.value?.querySelector<HTMLInputElement>(`[data-cell="${cell.row},${cell.column}"] input`) ??
    null
  )
}

function beginEdit(): void {
  if (!props.editable) return
  const cell = focusedCell.value
  if (cell && props.deletedRows?.has(cell.row)) return
  // Entering edit is a focus act — focus outranks the selection, so
  // the selection is spent (its tint would fight the editor ring).
  clearSelection()
  const input = editingInput()
  const raw = cell ? (props.rows[cell.row]?.[cell.column] ?? null) : null
  // A NULL cell edits from empty: appending to the 'NULL' placeholder
  // would stage its literal text.
  const initial = isNullish(raw) ? '' : display(raw)
  editing.value = true
  editDraft.value = initial
  editBaseline.value = initial
  editDiverged.value = false
  // Sync the DOM before returning: the typing entry's first keystroke
  // lands before Vue re-renders, so both the stale value and the
  // selected-state readonly must go now, or that keystroke is lost.
  if (input) {
    if (input.value !== initial) input.value = initial
    input.readOnly = false
  }
  // The caret keeps the position its entry left: a click parked it at
  // the insertion spot, navigation at the tail (append), a dblclick
  // selects the whole value. Forcing the tail here overrode the caret
  // a mid-value click had placed.
}

/** Double-click enters edit with the whole value selected — the
 *  replace entry, where plain typing appends. */
function onCellDblClick(): void {
  beginEdit()
  if (editing.value) editingInput()?.select()
}

function onEditInput(event: Event): void {
  editDraft.value = (event.target as HTMLInputElement).value
  editDiverged.value = editDraft.value !== editBaseline.value
}

function commitEdit(): void {
  const cell = focusedCell.value
  if (!editing.value || !cell) return
  const column = props.columns[cell.column]
  editing.value = false
  editDiverged.value = false
  // Entering edit without a keystroke changes nothing (a NULL cell's
  // empty draft would otherwise stage '' on a plain F2 + Enter).
  if (column && editDraft.value !== editBaseline.value) {
    emit('cellEdit', { row: cell.row, column: column.name, text: editDraft.value })
  }
}

function cancelEdit(): void {
  editing.value = false
  editDiverged.value = false
}

/** Numeric types right-align (magnitude comparison convention).
 *  Keyword matching stays immune to modifier order ("UNSIGNED BIGINT"
 *  vs "BIGINT UNSIGNED" — the driver reports the former). */
const NUMERIC_KEYWORDS = ['INT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'YEAR']

function isNumericColumn(type: string): boolean {
  const upper = type.toUpperCase()
  return NUMERIC_KEYWORDS.some((keyword) => upper.includes(keyword))
}

/** Style shared by the plain cell and its focused input — the NULL
 *  treatment and PK/FK decoration must read identically in both. */
function cellClasses(column: string, value: unknown): string[] {
  return [
    isNullish(value) && settings.nullStyle === 'italic-gray' ? 'text-muted-foreground/60 italic' : '',
    // Bold only: the primary key has no navigation, so an underline
    // would read as a link (or worse, strikethrough) — FK keeps its
    // dashed underline because that click jumps.
    column === props.primaryKey ? 'font-semibold text-foreground' : '',
    fkSet.value.has(column)
      ? 'text-primary underline decoration-dashed underline-offset-2'
      : '',
  ]
}

function focusCell(row: number, column: number): void {
  selectedColumn.value = null
  const current = focusedCell.value
  // Re-clicking the focused cell keeps the user's caret/selection — the
  // swap-in would otherwise re-select and wipe it.
  if (current && current.row === row && current.column === column) return
  // Leaving an edit by mouse: commit before the focus moves. The blur
  // path cannot cover this — the input is removed from the DOM on the
  // focus change, and a removed element never fires blur. Mid-IME the
  // draft holds pinyin, so the move aborts like the blur path does.
  if (editing.value) {
    if (composing.value) cancelEdit()
    else commitEdit()
  }
  focusedCell.value = { row, column }
}

// Live projection of the focused cell — the draft while editing, the
// merged value otherwise — so the preview dock follows keystroke by
// keystroke, not only on focus arrival.
const focusedProjection = computed(() => {
  const cell = focusedCell.value
  if (!cell) return null
  const column = props.columns[cell.column]
  return {
    row: cell.row,
    column: column?.name ?? '',
    type: column?.type ?? '',
    editable: props.editable && !props.deletedRows?.has(cell.row),
    value: editing.value ? editDraft.value : (props.rows[cell.row]?.[cell.column] ?? null),
  }
})

watch(focusedProjection, (projection) => {
  emit('cellFocus', projection)
})

// On every focus change: swap in the input with the caret at the end
// (container query, not a per-item ref — virtual rows remount and
// would null it; same lesson as the FilterBar popup).
watch(focusedCell, (cell) => {
  if (!cell) return
  void nextTick(() => {
    const input = viewport.value?.querySelector<HTMLInputElement>(
      `[data-cell="${cell.row},${cell.column}"] input`,
    )
    if (!input) return
    input.focus()
    const end = input.value.length
    input.setSelectionRange(end, end)
  })
})

// Rows replaced (new page / refresh): the stored coordinates no longer
// point at what the user clicked. The scroll itself resets only on a
// requery (scrollResetEpoch) — a refetch of the same query keeps the
// viewport and swaps the values in place. Appends keep both — the
// prefix is untouched, which is why the signal is an explicit epoch,
// not the rows reference.
watch(
  () => props.dataEpoch,
  () => {
    focusedCell.value = null
    selectedColumn.value = null
    clearSelection()
    editing.value = false
  },
)

// A requery (new filter/sort): the result set is different, so the
// viewport goes back to the top-left.
watch(
  () => props.scrollResetEpoch,
  () => {
    if (viewport.value) viewport.value.scrollTop = 0
    scrollLeft.value = 0
    if (header.value) header.value.style.transform = ''
  },
)

function moveFocus(rowDelta: number, columnDelta: number): void {
  const cell = focusedCell.value
  if (!cell) return
  const row = Math.min(props.rows.length - 1, Math.max(0, cell.row + rowDelta))
  const column = Math.min(
    props.columns.length - 1,
    Math.max(0, cell.column + columnDelta),
  )
  focusedCell.value = { row, column }
  void nextTick(() => {
    viewport.value
      ?.querySelector(`[data-cell="${row},${column}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

// --- selection entries: a press anchors a potential drag (the click
// that follows a no-drag press drops it again) and takes the focus
// (Excel's active cell); Shift+press spans from the current anchor.
// A started drag moves the extent alone — the focus stays put on the
// press origin, so the drag never disturbs the caret or the preview
// dock. ---
function onCellMouseDown(event: MouseEvent, row: number, column: number): void {
  if (event.button !== 0) return
  // A press inside the focused input is native caret/text-selection
  // territory — dragging from there never starts a cell selection.
  if ((event.target as HTMLElement).closest('input')) {
    // A bare press is still a focus act: the selection spends on the
    // press, not on the click that follows (Shift keeps extending).
    if (!event.shiftKey) clearSelection()
    return
  }
  // The press default is ours to skip: the focused input mounts only
  // after this handler runs, so Chromium resolves the click's focus
  // from the bare cell div — a blank-spot press resolves to the body
  // and lands AFTER our own focus(), stealing the caret (no caret,
  // no typing). Prevented, focus is ours alone to give.
  event.preventDefault()
  if (event.shiftKey) {
    ensureSelectionAnchor()
    selectionExtent.value = { row, column }
    focusCell(row, column)
    return
  }
  selectionAnchor.value = { row, column }
  selectionExtent.value = { row, column }
  focusCell(row, column)
  dragArmed.value = true
  dragStarted.value = false
  dragStart.x = event.clientX
  dragStart.y = event.clientY
  dragStart.t = event.timeStamp
}

function onCellMouseOver(event: MouseEvent, row: number, column: number): void {
  if (!dragArmed.value || !(event.buttons & 1)) return
  if (!dragStarted.value) {
    const dx = event.clientX - dragStart.x
    const dy = event.clientY - dragStart.y
    const distSq = dx * dx + dy * dy
    if (distSq < DRAG_DEAD_ZONE_PX * DRAG_DEAD_ZONE_PX) return
    // Small moves inside the delay window are click twitch; a wide
    // swipe starts immediately no matter how fast.
    if (
      distSq < DRAG_SWIPE_PX * DRAG_SWIPE_PX &&
      event.timeStamp - dragStart.t < DRAG_DELAY_MS
    ) {
      return
    }
    dragStarted.value = true
  }
  selectionExtent.value = { row, column }
}

function onCellClick(event: MouseEvent, row: number, column: number): void {
  if (!event.shiftKey) clearSelection()
  focusCell(row, column)
}

/** Any release ends the drag — including one outside the grid, which
 *  is why this rides the document, not a cell. A press that never
 *  crossed the dead zone was a click: its anchor goes back (the
 *  release-side click may not fire — the twitch moved the up-target
 *  to a neighboring cell). */
function onDragEnd(): void {
  if (dragArmed.value && !dragStarted.value) clearSelection()
  dragArmed.value = false
  dragStarted.value = false
}

// Navicat-style fill entry: a keystroke with a column selected routes
// to the column, not a cell (the selection cleared the cell focus, so
// nothing else owns the keyboard). Strokes aimed at some control's own
// input — filter bar, menus, dialogs — are that control's; the host
// opens its fill flow anchored under the column header, with the
// stroke as the first character.
function onColumnTypeKeydown(event: KeyboardEvent): void {
  if (selectedColumn.value === null || editing.value) return
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key.length !== 1 && event.key !== 'Backspace') return
  if (!props.editable) return
  const index = selectedColumn.value
  const column = props.columns[index]
  if (!column || column.name === props.primaryKey) return
  event.preventDefault()
  const rect = header.value?.querySelector(`[data-col="${index}"]`)?.getBoundingClientRect()
  emit('columnFill', {
    key: event.key === 'Backspace' ? '' : event.key,
    column: column.name,
    x: rect?.left ?? 0,
    y: (rect?.bottom ?? 0) + 6,
  })
}

/** Modifier combos (word jumps, selection extend) keep native caret
 *  behavior — only bare arrows hand over to the grid. */
function hasModifier(event: KeyboardEvent): boolean {
  return event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
}

/** Ctrl/Cmd/Alt combos (word jumps and their kin) keep native caret
 *  behavior in the unedited cell; Shift alone spans the selection. */
function hasWordModifier(event: KeyboardEvent): boolean {
  return event.ctrlKey || event.metaKey || event.altKey
}

function onFocusedKeydown(event: KeyboardEvent): void {
  if (!focusedCell.value) return
  // While composing, Enter/Esc/Tab belong to the IME (confirm or
  // cancel the composition), not to the grid — treating them as
  // commit/cancel/reply would rip the edit out mid-composition.
  if (composing.value && ['Enter', 'Escape', 'Tab'].includes(event.key)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    if (editing.value) cancelEdit()
    else {
      focusedCell.value = null
      clearSelection()
    }
    return
  }
  if (event.key === 'F2' || (event.key === 'Enter' && !editing.value)) {
    event.preventDefault()
    beginEdit()
    return
  }
  if (event.key === 'Enter' && editing.value) {
    event.preventDefault()
    commitEdit()
    clearSelection()
    moveFocus(1, 0)
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault() // grid navigation, not focus-chain walking
    if (editing.value) commitEdit()
    clearSelection()
    moveFocus(0, event.shiftKey ? -1 : 1)
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    // Vertical arrows never move a single-line input's caret, so they
    // walk the grid in both modes — except mid-IME, where they drive
    // the candidate list. Leaving edit commits first (Tab/Enter rule).
    if (editing.value && (composing.value || hasModifier(event))) return
    event.preventDefault()
    if (editing.value) commitEdit()
    if (event.shiftKey) {
      ensureSelectionAnchor()
    } else {
      clearSelection()
    }
    moveFocus(event.key === 'ArrowDown' ? 1 : -1, 0)
    if (event.shiftKey) extendSelectionToFocus()
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    const columnDelta = event.key === 'ArrowLeft' ? -1 : 1
    if (!editing.value) {
      // Bare arrows stay with the caret (mid-value placement); Shift
      // spans the selection instead, unless a word-jump modifier
      // claims the stroke.
      if (event.shiftKey && !hasWordModifier(event)) {
        event.preventDefault()
        ensureSelectionAnchor()
        moveFocus(0, columnDelta)
        extendSelectionToFocus()
      }
      return
    }
    // Horizontal arrows stay with the caret (mid-value placement,
    // Ctrl word jumps, Shift selection). Only a collapsed caret
    // already at the edge hands the stroke to the grid.
    if (composing.value || hasModifier(event)) return
    const input = editingInput()
    if (!input) return
    const collapsed = input.selectionStart === input.selectionEnd
    const atEdge =
      event.key === 'ArrowLeft'
        ? input.selectionStart === 0
        : input.selectionEnd === input.value.length
    if (collapsed && atEdge) {
      event.preventDefault()
      commitEdit()
      clearSelection()
      moveFocus(0, columnDelta)
    }
    return
  }
  // Delete on a focused cell (not editing — the caret owns it there)
  // toggles the row's staged delete; the host owns the state machine.
  if (event.key === 'Delete' && !editing.value) {
    if (!props.editable || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    emit('rowDelete', { row: focusedCell.value.row })
    return
  }
  // Printable keys and Backspace start an edit at the caret: after
  // navigation it sits at the tail (append/trim); after a click, at
  // the spot the user picked. Clearing a whole value is Ctrl+A +
  // Delete territory, not one stroke.
  if (
    !editing.value &&
    ((event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) ||
      event.key === 'Backspace')
  ) {
    beginEdit()
  }
}

function onEditBlur(): void {
  // The edit spec's default: leaving the cell commits it. Esc already
  // dropped out of edit mode; IME composition aborts half-typed input.
  if (editing.value && !composing.value) commitEdit()
}

// The dev grid probe (#/dev/grid) mounts this component against mock
// data and mirrors these live; product code never touches them.
defineExpose({
  focusedCell,
  editing,
  composing,
  editDraft,
  editBaseline,
  selectionAnchor,
  selectionExtent,
  selectedRange,
  selectedColumn,
  dragArmed,
  dragStarted,
})
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
    <!-- header (synced to body horizontal scroll) -->
    <div class="overflow-hidden border-b border-border bg-muted/50">
      <div
        ref="header"
        class="relative h-7 font-mono text-xs font-bold leading-7 text-foreground"
        :style="{ width: totalWidth + 'px' }"
      >
        <div
          v-for="view in visibleColumns"
          :key="view.column.name"
          class="absolute top-0 h-7 cursor-pointer truncate px-2 font-semibold"
          :class="view.index === selectedColumn ? 'text-primary' : ''"
          :style="{ left: view.left + 'px', width: view.width + 'px' }"
          :data-col="view.index"
          @click="selectColumn(view.index)"
          @contextmenu.prevent.stop="onHeaderContext($event, view.column.name, view.index)"
        >
          {{ view.column.name }}
          <span
            v-if="view.column.name === primaryKey"
            class="ml-0.5 rounded bg-warning/15 px-1 text-4xs font-semibold text-warning"
          >
            PK
          </span>
          <!-- fill marker: the whole loaded range of this column is
               staged with one value -->
          <span
            v-if="filledColumns?.includes(view.column.name)"
            class="ml-0.5 inline-block size-1 rounded-full bg-success"
          />
          <!-- active sort indicator (the menu segment shows the full state) -->
          <ArrowUp
            v-if="sort && sort.column === view.column.name && sort.dir === 'asc'"
            class="ml-0.5 inline size-2.5 text-muted-foreground"
          />
          <ArrowDown
            v-else-if="sort && sort.column === view.column.name && sort.dir === 'desc'"
            class="ml-0.5 inline size-2.5 text-muted-foreground"
          />
          <!-- resize handle: drag to resize, double-click to reset -->
          <span
            class="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize hover:bg-primary/50"
            @click.stop
            @mousedown="beginResize(view.column, $event)"
            @dblclick.stop="resetWidth(view.column)"
          />
        </div>
      </div>
    </div>

    <!-- body -->
    <div ref="viewport" class="selectable flex-1 overflow-auto" @scroll.passive="onScroll">
      <!-- explicit empty state: loaded-and-empty must read differently
           from still-loading (spinner) and from real NULL cells -->
      <div
        v-if="rows.length === 0"
        class="flex h-full items-center justify-center text-2xs text-muted-foreground"
      >
        {{ t('workspace.noRows') }}
      </div>
      <div
        v-else
        :style="{ height: virtualizer.getTotalSize() + 'px', width: totalWidth + 'px', position: 'relative' }"
      >
        <div
          v-for="virtualRow in virtualizer.getVirtualItems()"
          :key="virtualRow.index"
          class="absolute left-0 top-0 w-full font-mono text-2xs"
          :class="deletedRows?.has(virtualRow.index) ? 'bg-error/15' : ''"
          :style="{ transform: `translateY(${virtualRow.start}px)`, height: ROW_HEIGHT + 'px' }"
        >
          <div
            v-for="view in visibleColumns"
            :key="view.column.name"
            class="absolute top-0 flex h-full items-center truncate px-2"
            :class="[
              view.left > 0 ? 'border-l border-border/25' : '',
              isNumericColumn(view.column.type) ? 'justify-end text-right' : '',
              view.index === selectedColumn ? 'bg-primary/5' : '',
              changedCells?.has(`${virtualRow.index},${view.index}`) ? 'bg-success/15' : '',
              selectionTint(virtualRow.index, view.index),
              ...cellClasses(view.column.name, rows[virtualRow.index][view.index]),
            ]"
            :style="{ left: view.left + 'px', width: view.width + 'px' }"
            :data-cell="`${virtualRow.index},${view.index}`"
            @mousedown="onCellMouseDown($event, virtualRow.index, view.index)"
            @mouseover="onCellMouseOver($event, virtualRow.index, view.index)"
            @click="onCellClick($event, virtualRow.index, view.index)"
            @contextmenu.prevent.stop="
              onCellContext(
                $event,
                view.column.name,
                view.index,
                rows[virtualRow.index][view.index],
                virtualRow.index,
              )
            "
          >
            <input
              v-if="
                focusedCell &&
                focusedCell.row === virtualRow.index &&
                focusedCell.column === view.index
              "
              :value="editing ? editDraft : focusDisplay(rows[virtualRow.index][view.index])"
              :placeholder="editing ? '' : display(rows[virtualRow.index][view.index])"
              :readonly="!editing"
              class="absolute inset-0 h-full w-full cursor-text px-2 font-mono text-2xs text-foreground not-italic outline-none"
              :class="[
                // Navicat's three-state read: selected = deep fill,
                // selection = light fill, editing = border + opened
                // background (green once diverged).
                editing
                  ? 'bg-background ring-2 ring-inset ' +
                    (editDiverged ? 'ring-success' : 'ring-primary')
                  : 'bg-primary/25',
                !editing && isNullish(rows[virtualRow.index][view.index])
                  ? 'placeholder:text-muted-foreground/60' +
                    (settings.nullStyle === 'italic-gray' ? ' placeholder:italic' : '')
                  : '',
              ]"
              spellcheck="false"
              @beforeinput="editing || $event.preventDefault()"
              @input="onEditInput"
              @keydown="onFocusedKeydown"
              @blur="onEditBlur"
              @dblclick="onCellDblClick"
              @compositionstart="composing = true"
              @compositionend="composing = false"
            />
            <template v-else>{{ display(rows[virtualRow.index][view.index]) }}</template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
