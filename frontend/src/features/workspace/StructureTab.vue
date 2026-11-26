<script setup lang="ts">
/**
 * A table's structure tab: the column-level structure editor's host.
 * The fields facet is the working grid (the draft staged from the live
 * columns — edits land in the buffer, the changed cells carry the
 * unsaved mark), the strip below mirrors the selected row (same
 * buffer, second entry), and the preview band renders the server's
 * plan for the draft. Commit applies the reviewed statements; while it
 * runs the apply verb holds its loading state beside the stop verb — a
 * stop leaves what executed in effect.
 */
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleOff,
  ClipboardPaste,
  Copy,
  CornerDownRight,
  Fingerprint,
  Key,
  Layers,
  ListTree,
  Plus,
  Quote,
  CircleStop,
  Trash2,
  Undo2,
} from 'lucide-vue-next'
import DataTable from '@/components/data/DataTable.vue'
import IndexPartsPopover from './IndexPartsPopover.vue'
import StructureAttributeForm from './StructureAttributeForm.vue'
import { ROW_HEIGHT } from '@/components/data/columnSizing'
import { seatMoves, seatTargetAt } from '@/components/data/rowMotion'
import type { SelectionScope } from '@/components/data/useCellInteraction'
import SqlTextView from './SqlTextView.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import UiToast from '@/components/ui/UiToast.vue'
import { rpcErrorMessage, structurePlanErrorMessage } from '@/lib/errors'
import { delayedTrue } from '@/lib/delayedTrue'
import {
  INDEX_COLUMN_SPEC,
  INDEX_FIELD_COLUMNS,
  INDEX_SELECTION_CLEAR_TEXT,
  INDEX_TEXT_COLUMNS,
  indexRowValues,
} from '@/lib/indexGridColumns'
import { MYSQL_TYPE_OPTIONS, joinTypeText, splitTypeText, typeValueText } from '@/lib/mysqlTypes'
import { defaultCellText, defaultFromCellText } from '@/lib/mysqlDefaults'
import { unsignedInHead, withUnsignedInHead } from '@/lib/mysqlTypes'
import type { CellEditorFn } from '@/components/data/cellEditor'
import { RpcError } from '@/api/rpc'
import type { StructureApplyResult } from '@/api/structure'
import type { StructureField } from '@/lib/structureDiff'
import type { ResultColumn } from '@/api/query'
import type { StructureTab } from '@/stores/workspace'
import { useWorkspaceStore } from '@/stores/workspace'
import { useStructureEdit } from './useStructureEdit'

const props = defineProps<{ tab: StructureTab }>()

const { t } = useI18n()

const edit = useStructureEdit(props.tab)
const workspace = useWorkspaceStore()

/** A reload keeps the grid mounted over its stale draft; the busy
 *  layer paints only when the load outlives the grace window — a
 *  fast reload swaps data with no loading flash at all. */
const loadingPaint = delayedTrue(edit.loading, 250)

onMounted(() => {
  void edit.load()
  window.addEventListener('mousemove', onPreviewResizeMove)
  window.addEventListener('mouseup', onPreviewResizeEnd)
})

// Tab-strip mirror: the staged count feeds the close confirm, the
// apply flag rides the busy marker — the data tab's contract.
watch(
  [() => edit.applying.value, () => edit.dirtyCount.value],
  () => {
    workspace.setTabStatus(props.tab.id, {
      busy: edit.applying.value,
      pending: edit.dirtyCount.value,
    })
  },
  { immediate: true },
)
// Closing the tab stops its in-flight apply query; statements already
// executed stay executed (DDL commits implicitly). A drag cannot
// survive a KeepAlive switch either (the hidden strip measures zero).
onBeforeUnmount(() => {
  workspace.clearTabStatus(props.tab.id)
  clearMirror()
  if (edit.applying.value) void edit.cancelApply()
  endGripDrag?.()
  window.removeEventListener('mousemove', onPreviewResizeMove)
  window.removeEventListener('mouseup', onPreviewResizeEnd)
})
onDeactivated(() => endGripDrag?.())

// --- sections: the sub-tab strip over the editor's facets -----------

const sections = ['fields', 'indexes', 'foreignKeys', 'checks', 'triggers', 'options'] as const
type Section = (typeof sections)[number]

const activeSection = ref<Section>('fields')

// --- the fields facet: the draft as an editable grid ------------------

/** Server-vocabulary attributes (the structure domain's words, not
 *  translated — same convention as the inspector's raw values). Type
 *  reads as three columns — the family, its parameters (Value), and
 *  unsigned — and Key rides after Default, the read order the row's
 *  story tells. */
const structureColumns: ResultColumn[] = [
  { name: 'Field', type: 'text', nullable: true },
  { name: 'Type', type: 'text', nullable: true },
  { name: 'Value', type: 'text', nullable: true },
  { name: 'Unsigned', type: 'text', nullable: true },
  { name: 'Null', type: 'text', nullable: true },
  { name: 'Default', type: 'text', nullable: true },
  { name: 'Key', type: 'text', nullable: true },
  { name: 'Comment', type: 'text', nullable: true },
]

/** The columns each editable field paints — the type field owns
 *  three (the Key column paints the primary field's toggle; UNI/MUL
 *  marks stay read-only projections). Position has no cell — its seat
 *  mark lives on the drag grip, the verb's own home. */
const fieldColumns: Partial<Record<StructureField, readonly number[]>> = {
  name: [0],
  type: [1, 2, 3],
  nullable: [4],
  default: [5],
  primary: [6],
  comment: [7],
}
const columnToField: Record<string, StructureField> = {
  Field: 'name',
  Type: 'type',
  Value: 'type',
  Null: 'nullable',
  Default: 'default',
  Comment: 'comment',
}

/** Header labels by column name — the same keys the strip's form
 *  labels use, so the two entries read as one vocabulary. */
const structureHeaderLabels = computed<Record<string, string>>(() => ({
  Field: t('structure.fields.name'),
  Type: t('structure.fields.type'),
  Value: t('structure.fields.value'),
  Unsigned: t('structure.fields.unsigned'),
  Null: t('structure.fields.notNull'),
  Default: t('structure.fields.default'),
  Key: t('structure.fields.key'),
  Comment: t('structure.fields.comment'),
}))

/** The per-cell in-cell editors (both grids share one mapping):
 *  the Type column suggests the dialect's families, the Default
 *  column its state words and the row's type family's common
 *  defaults — free text stays; the Null and Unsigned columns toggle
 *  directly on their always-on checkboxes. */
const structureCellEditor: CellEditorFn = (column, row) => {
  if (column.name === 'Type') return { kind: 'combobox', options: MYSQL_TYPE_OPTIONS }
  if (column.name === 'Null') {
    // A primary member's Null cell paints the plan's own fold (NOT
    // NULL whatever the draft flag says) — a display, not a verb; the
    // Key cell's value carries the membership boolean.
    return { kind: 'checkbox', disabled: row?.[6] === true }
  }
  if (column.name === 'Unsigned') return { kind: 'checkbox' }
  // The Key cell toggles where the value is the membership boolean;
  // rows with their own index mark (UNI/MUL) stay read-only.
  if (column.name === 'Key' && typeof row?.[6] === 'boolean') return { kind: 'checkbox' }
  // The Default cell edits as plain text: a typed text is the literal,
  // an empty commit clears the default, the null and empty-string
  // states stage from the cell menu.
  return null
}

/** The Key cell's icon: the live key projection (PRI/UNI/MUL) as one
 *  glyph each — primary in the PK warning color — the word under the
 *  title. */
const KEY_MARK_ICONS: Record<string, { icon: Component; class: string }> = {
  PRI: { icon: Key, class: 'text-warning-text' },
  UNI: { icon: Fingerprint, class: 'text-foreground' },
  MUL: { icon: Layers, class: 'text-muted-foreground' },
}

/** The primary toggle's unchecked paint: the cell reads empty. The
 *  entry stays (a null would fall back to a bare checkbox control);
 *  invisibility keeps the icon branch and its whole-cell click. */
const KEY_TOGGLE_OFF_ICON = { icon: Key, class: 'invisible' }

function structureCellIcon(column: ResultColumn, value: unknown) {
  if (column.name !== 'Key') return null
  if (typeof value === 'boolean') {
    // The toggle's own paint: the key glyph checked, a ghost unchecked —
    // an empty cell would hide the affordance.
    return value ? KEY_MARK_ICONS.PRI : KEY_TOGGLE_OFF_ICON
  }
  return KEY_MARK_ICONS[String(value ?? '')] ?? null
}

/** The Key cell's value: the primary toggle's boolean on every row the
 *  key's membership addresses (a live member, or an unindexed column);
 *  rows carrying their own index keep the live projection (UNI/MUL) —
 *  a read-only mirror the editor never paints over. */
function keyCellOf(row: typeof edit.draft.value[number]): boolean | string {
  if (row.origin !== null) {
    const mark = edit.keyMarkByRow.value.get(row.id) ?? ''
    if (mark !== '' && mark !== 'PRI') return mark
  }
  return row.primary
}

function rowOf(row: typeof edit.draft.value[number]): unknown[] {
  const type = splitTypeText(row.type)
  return [
    row.name,
    withUnsignedInHead(type.head, false),
    typeValueText(row.type),
    unsignedInHead(type.head),
    // The Null column paints the rendered nullability — checked = the
    // constraint on; a primary member renders NOT NULL whatever its
    // draft flag says (the plan's own fold).
    !(row.nullable && !row.primary),
    // The Default cell paints the state's SQL face: the NULL marker
    // for no default, the two-quote literal for the empty string,
    // anything else as itself — no state shares another's face.
    defaultCellText(row.default),
    keyCellOf(row),
    row.comment,
  ]
}

const structureRows = computed(() => edit.draft.value.map(rowOf))

/** Rows staged for delete, by grid row index — the data grid's dimmed
 *  staged-delete paint (reversible until the apply). */
const deletedRows = computed(
  () =>
    new Set(
      edit.draft.value
        .map((row, index) => (row.deleted ? index : -1))
        .filter((index) => index >= 0),
    ),
)

/** The type field's marks land on the cells that actually changed
 *  display: the family word (Type), the parameters (Value), the
 *  unsigned modifier (Unsigned) — one toggle must not paint the two
 *  cells it never touched. */
function addTypeMarks(changed: Set<string>, rowPrefix: string, row: typeof edit.draft.value[number]): void {
  const live = edit.original.value.find((column) => column.name === row.origin)
  if (!live) return
  const liveParts = splitTypeText(live.type)
  const rowParts = splitTypeText(row.type)
  if (withUnsignedInHead(rowParts.head, false) !== withUnsignedInHead(liveParts.head, false)) {
    changed.add(`${rowPrefix},1`)
  }
  if (typeValueText(row.type) !== typeValueText(live.type)) {
    changed.add(`${rowPrefix},2`)
  }
  if (unsignedInHead(rowParts.head) !== unsignedInHead(liveParts.head)) {
    changed.add(`${rowPrefix},3`)
  }
}

/** The unsaved mark on edited cells ("row,col" pairs, the grid's
 *  contract); a new row marks all five fields. A seat move carries no
 *  tint — the grip's own standing mark is its one language. Mid-drag
 *  the set is empty: the live reordering's intermediate states are not
 *  intent, marks appear where the row lands. */
const changedCells = computed(() => {
  if (dragRowId.value !== null) return new Set<string>()
  const changed = new Set<string>()
  edit.draft.value.forEach((row, rowIndex) => {
    const fields = row.origin === null
      ? ['name', 'type', 'nullable', 'default', 'comment'] as StructureField[]
      : [...(edit.changedFieldsByRow.value.get(row.id) ?? [])]
    for (const field of fields) {
      if (field === 'type' && row.origin !== null) {
        addTypeMarks(changed, String(rowIndex), row)
        continue
      }
      for (const column of fieldColumns[field] ?? []) changed.add(`${rowIndex},${column}`)
    }
  })
  return changed
})

/** Fixed widths for the attribute columns whose content shape is known
 *  (a family word, its parameters, a yes/no flag, the three-letter key
 *  marks, common default spellings); Field and Comment are free text
 *  and keep the grid's text default. Local map, not persisted —
 *  dragging a header still adjusts it. */
const widthOverrides = ref<Record<string, number>>({
  Type: 140,
  Value: 80,
  Unsigned: 70,
  Null: 70,
  Key: 44,
  Default: 150,
})

// --- edits: two grids, one buffer --------------------------------------

/** The Type and Value columns edit the one type field — a Type-cell
 *  text goes through the stash compose (families swap, parameters
 *  park and restore), a Value-cell text lands on the current head. */
function stageText(rowIndex: number, column: string, text: string): void {
  const row = edit.draft.value[rowIndex]
  if (!row) return
  if (column === 'Type') {
    edit.stageField(row.id, 'type', text)
  } else if (column === 'Value') {
    edit.stageTypeParams(row.id, text)
  } else if (column === 'Default') {
    // The cell's reserved words fold to their states; literals pass.
    edit.stageField(row.id, 'default', defaultFromCellText(text))
  } else {
    const field = columnToField[column]
    if (field) edit.stageField(row.id, field, text) // Key, Unsigned: read-only or checkbox
  }
}

function onGridEdit(payload: { row: number; column: string; text: string }): void {
  if (editLocked.value) return
  const row = edit.draft.value[payload.row]
  if (row) edit.selectedRowId.value = row.id
  stageText(payload.row, payload.column, payload.text)
}

/** A direct toggle from a checkbox column — Null flips the
 *  constraint, Unsigned writes the family word's modifier (the only
 *  columns that emit this; the editor mapping says so). */
function onGridToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.draft.value[payload.row]
  if (!row) return
  edit.selectedRowId.value = row.id
  if (payload.column === 'Null') {
    // A primary member's Null cell is the disabled display (the plan
    // folds NOT NULL); the activation still lands here, so the verb
    // filters it the way the Key column's read-only marks do.
    if (!row.primary) edit.stageField(row.id, 'nullable', !row.nullable)
  } else if (payload.column === 'Key') {
    // The cellToggle also fires on the read-only mark cells (icon
    // cells block editing); only the membership boolean toggles.
    if (typeof keyCellOf(row) === 'boolean') {
      edit.stageField(row.id, 'primary', !row.primary)
    }
  } else if (payload.column === 'Unsigned') {
    // The modifier flips on the current type as it stands — the head
    // carries its parameters through, no mainstream refill.
    const parts = splitTypeText(row.type)
    const head = withUnsignedInHead(parts.head, !unsignedInHead(parts.head))
    edit.stageField(row.id, 'type', joinTypeText(head, parts.params))
  }
}

/** Ctrl/Cmd+Delete and the menu's delete share this — the keyboard
 *  batch-stages a spanning selection; on a single row it toggles
 *  (the data grid's mind: the second press undoes). */
function onGridRowDelete(payload: { row: number; selection: SelectionScope | null }): void {
  if (edit.applying.value) return
  if (payload.selection && payload.selection.rows.length > 1) {
    edit.stageDeletes(
      payload.selection.rows
        .map((rowIndex) => edit.draft.value[rowIndex]?.id)
        .filter((id): id is number => id !== undefined),
    )
    return
  }
  const row = edit.draft.value[payload.row]
  if (!row) return
  if (row.deleted) edit.unstageDelete(row.id)
  else edit.stageDelete(row.id)
}

/** Structured paste — the data grid's contract: text carrying tabs or
 *  newlines fills cell by cell from the focused cell (top-left when
 *  nothing holds focus), clamped to the draft's rows and the grid's
 *  columns; a plain single value stays with the input's native paste.
 *  The read-only Key column consumes its field without staging, so a
 *  whole-row copy from a tabular source keeps its column alignment. */
function onGridPaste(event: ClipboardEvent): void {
  if (edit.applying.value) return
  const text = event.clipboardData?.getData('text') ?? ''
  if (!text.includes('\n') && !text.includes('\t')) return
  event.preventDefault()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const anchorRow = gridEl.value?.focusedCell?.row ?? 0
  const anchorColumn = gridEl.value?.focusedCell?.column ?? 0
  let staged = false
  for (const [rowOffset, line] of lines.entries()) {
    const rowIndex = anchorRow + rowOffset
    if (rowIndex >= edit.draft.value.length) break
    const fields = line.split('\t')
    for (let field = 0; field < fields.length; field++) {
      const slot = anchorColumn + field
      if (slot >= structureColumns.length) break
      const column = structureColumns[slot].name
      if (!columnToField[column]) continue
      stageText(rowIndex, column, fields[field])
      staged = true
    }
  }
  // The paste replaced the focused cell's content; its edit session
  // would clobber the staged values on blur — the draft is dead text.
  if (staged) gridEl.value?.cancelEdit()
}

/** A spanning selection's batch verbs. Fill writes the typed text
 *  wherever the column has a field — the structured paste's mapping
 *  (Key and Unsigned carry none). Delete clears the columns whose
 *  empty value is a valid edit state (the Default folds to its
 *  no-clause state); Field and Type have no empty edit state (an
 *  empty name the plan refuses, an empty type carries the live one),
 *  and Null, Key, Unsigned are toggles and marks. */
const SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = {
  Value: '',
  Default: '',
  Comment: '',
}

function stageSelectionEdits(edits: Array<{ row: number; column: string; text: string }>): void {
  for (const { row, column, text } of edits) stageText(row, column, text)
}

function onGridSelectionFill(payload: {
  text: string
  selection: { cells: Array<{ row: number; column: number }> }
}): void {
  if (edit.applying.value) return
  stageSelectionEdits(
    payload.selection.cells.flatMap(({ row, column }) => {
      const name = structureColumns[column]?.name
      return name ? [{ row, column: name, text: payload.text }] : []
    }),
  )
}

function onGridSelectionClear(payload: {
  selection: { cells: Array<{ row: number; column: number }> }
}): void {
  if (edit.applying.value) return
  stageSelectionEdits(
    payload.selection.cells.flatMap(({ row, column }) => {
      const name = structureColumns[column]?.name
      const text = name ? SELECTION_CLEAR_TEXT[name] : undefined
      return name && text !== undefined ? [{ row, column: name, text }] : []
    }),
  )
}

// --- the bottom-dock mirror: the text-semantic cells project into
// the preview panel (the data tab's contract); the Type column
// mirrors read-only (its combobox and the stash compose have no
// dock-side spelling), Null, Unsigned, and Key carry no text. ---

const DOCK_MIRROR_COLUMNS = new Set(['Field', 'Type', 'Value', 'Default', 'Comment'])

/** The draft row the dock mirror points at — the strip's row 0 maps
 * to the selection's row, so dock-side edits need the draft index,
 * not the grid-local one. */
const mirrorDraftRow = ref<number | null>(null)

function mirrorCell(
  rowIndex: number,
  column: string,
  editable: boolean,
  value: unknown,
): void {
  const row = edit.draft.value[rowIndex]
  if (!row) return
  edit.selectedRowId.value = row.id
  mirrorDraftRow.value = rowIndex
  workspace.previewCell = DOCK_MIRROR_COLUMNS.has(column)
    ? {
        row: rowIndex,
        column,
        type: 'text',
        value,
        tabId: props.tab.id,
        editable: editable && column !== 'Type' && !editLocked.value,
      }
    : null
}

function clearMirror(): void {
  mirrorDraftRow.value = null
  if (workspace.previewCell?.tabId === props.tab.id) workspace.previewCell = null
}

/** The grid's focus — the mirror's row is the addressed draft row. */
function onGridFocus(
  cell: { row: number; column: string; editable?: boolean; value?: unknown } | null,
): void {
  if (cell === null) {
    clearMirror()
    return
  }
  mirrorCell(cell.row, cell.column, cell.editable === true, cell.value ?? null)
}

// A replacing load invalidates the focused-cell mirror — the
// projected cell belongs to a draft about to disappear.
watch(edit.loading, (busy) => {
  if (busy) clearMirror()
})

// Dock-side edits route back through the store channel into the same
// staging every grid edit takes (the Default fold included); the
// mirror's draft row, not the payload's grid row, addresses it.
watch(
  () => workspace.previewEdit,
  (request) => {
    if (!request || request.tabId !== props.tab.id) return
    workspace.previewEdit = null
    const rowIndex = mirrorDraftRow.value
    if (request.column === 'Type' || rowIndex === null || editLocked.value) return // the read-only mirror
    stageText(rowIndex, request.column, request.text)
  },
)

// --- the SQL preview's resizable band --------------------------------

/** The lower band: the plan as one highlighted reader (one document —
 *  selection crosses statements like a code editor's) with the risk
 *  counts riding under it. The drag runs on window listeners (the
 *  standard split pattern — pointer capture on the handle itself
 *  breaks when the height change reflows the element under the
 *  cursor). */
const previewBand = ref<HTMLElement | null>(null)
const previewHeight = ref(96)
let previewDrag: { startY: number; startHeight: number } | null = null

function onPreviewResizeStart(event: MouseEvent): void {
  previewDrag = { startY: event.clientY, startHeight: previewHeight.value }
}

function onPreviewResizeMove(event: MouseEvent): void {
  if (!previewDrag || !previewBand.value) return
  // The ceiling is the card itself: leave the toolbar, the section
  // strip, and a working minimum of the facet above; beyond that the
  // band takes whatever the card has.
  const card = previewBand.value.parentElement
  const max = card ? Math.max(96, card.clientHeight - 208) : 320
  previewHeight.value = Math.max(
    48,
    Math.min(max, previewDrag.startHeight + previewDrag.startY - event.clientY),
  )
}

function onPreviewResizeEnd(): void {
  previewDrag = null
}

/** The whole plan as one runnable script — the reader's document and
 *  the copy-all payload, same text. */
const previewSql = computed(() =>
  (edit.plan.value?.statements ?? []).map((statement) => statement.sql).join('\n'),
)

function copyPreview(): void {
  void navigator.clipboard?.writeText(previewSql.value)
}

/** The preview's left anchor: the grid's first data cell border (the
 *  gutter's width), so the band's title and verbs line up with the
 *  table's own left edge. */
// --- the row-verbs strip: a narrow column floating over the grid's
// left edge (the insert editor's vocabulary — the eye lands there),
// following the grid's vertical scroll. ---

const gridEl = ref<InstanceType<typeof DataTable> | null>(null)

/** Run one order-changing verb with the settle slide: the pre-move ids
 *  are captured, the verb mutates, and the grid slides every displaced
 *  row from the seat it just left (rowMotion.seatMoves handed to the
 *  grid in the same tick as the mutation — that tick is where the
 *  mid-flight residuals are sampled). */
function withSeatSlide(verb: () => void): void {
  const before = edit.draft.value.map((row) => row.id)
  verb()
  gridEl.value?.slideRows(seatMoves(before, edit.draft.value.map((row) => row.id)))
}
const rowScrollTop = ref(0)

watch(
  () => gridEl.value?.viewport,
  (el, _, onCleanup) => {
    if (!el) return
    const sync = (): void => {
      rowScrollTop.value = el.scrollTop
    }
    el.addEventListener('scroll', sync, { passive: true })
    onCleanup(() => el.removeEventListener('scroll', sync))
  },
  { immediate: true },
)

// --- the seat drag: the grid's trailing grip column reports the
// press; the draft is the live preview — the grid reflows on every
// move, so the row itself is the drag ghost. A press without travel
// only selects the row. ---

const dragRowId = ref<number | null>(null)
let endGripDrag: (() => void) | null = null

/** Rows whose seat moved from the server's ordinal, by grid index —
 *  the grip verb's standing mark on the row tint. */
const movedRows = computed(() => {
  const moved = new Set<number>()
  edit.draft.value.forEach((row, index) => {
    if (edit.changedFieldsByRow.value.get(row.id)?.has('position')) moved.add(index)
  })
  return moved
})

function onGripPointerDown(event: PointerEvent, rowId: number): void {
  if (event.button !== 0) return
  // A reload swaps the draft and its row ids mid-gesture; an in-flight
  // apply replays the same hazard through its trailing reload.
  if (edit.loading.value || edit.applying.value) return
  const row = edit.draft.value.find((candidate) => candidate.id === rowId)
  if (!row || row.deleted) return
  edit.selectedRowId.value = rowId
  dragRowId.value = rowId
  edit.holdPlan() // the SQL regenerates once on release, not per swap
  const startY = event.clientY
  let travelled = false
  const move = (e: PointerEvent): void => {
    if (!travelled && Math.abs(e.clientY - startY) < 3) return
    travelled = true
    const viewport = gridEl.value?.viewport
    if (!viewport) return
    // the viewport's top is row zero's unscrolled top; the scroll
    // offset carries the band math back onto the content
    const target = seatTargetAt(
      e.clientY,
      viewport.getBoundingClientRect().top,
      viewport.scrollTop,
      edit.draft.value.length,
      ROW_HEIGHT,
    )
    withSeatSlide(() => edit.moveRowTo(rowId, target))
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    dragRowId.value = null
    endGripDrag = null
    edit.releasePlan() // the gesture's one replan
    // The settle cue on top of the slide: the landed row breathes once
    // (the reveal language, viewport untouched) while its siblings
    // finished their seat-swap glide via withSeatSlide above.
    if (travelled) {
      const index = edit.draft.value.findIndex((row) => row.id === rowId)
      if (index >= 0) gridEl.value?.breatheRow(index)
    }
  }
  endGripDrag = up
  window.addEventListener('pointermove', move)
  // pointercancel (the OS/browser revoking the pointer stream) carries
  // no pointerup after it — without this arm, a cancelled drag would
  // leave the plan hold stuck for the tab's lifetime.
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

/** The trailing grip column's press, grid-row addressed → draft row. */
function onGripPress(row: number, event: PointerEvent): void {
  const rowId = edit.draft.value[row]?.id
  if (rowId !== undefined) onGripPointerDown(event, rowId)
}

// --- the cell menu: the editor's own cell verbs ------------------------

const menu = ref<{
  x: number
  y: number
  rowIndex: number
  column: string
  text: string
  rowId: number
  /** Draft row ids under a spanning selection, split by state — the
   *  batch verbs ride each bucket (the data grid's menu contract:
   *  Delete Rows over the live ones, Undo Delete over the staged
   *  ones); null keeps the single-row verbs. */
  removeBatchIds: number[] | null
  restoreBatchIds: number[] | null
  rowDeleted: boolean
  /** The row takes a null default (a NOT NULL column cannot). */
  nullable: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  /** The focused cell's field staged away from live — the single
   *  unstage verb; null keeps it off the menu. */
  unstageCell: { rowId: number; field: string } | null
  /** Every selected cell's staged-away field — the batch unstage. */
  unstageCellBatch: Array<{ rowId: number; field: string }> | null
} | null>(null)

function onGridMenu(payload: {
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
}): void {
  // The menu's verbs all stage — a locked surface or a running apply
  // keeps the menu from opening at all.
  if (editLocked.value) return
  const row = edit.draft.value[payload.row]
  if (!row) return
  const selectedRows = payload.selection && payload.selection.rows.length > 1 ? payload.selection.rows : null
  let removeBatchIds: number[] | null = null
  let restoreBatchIds: number[] | null = null
  if (selectedRows) {
    const toDelete: number[] = []
    const toRestore: number[] = []
    for (const rowIndex of selectedRows) {
      const scoped = edit.draft.value[rowIndex]
      if (!scoped) continue
      ;(scoped.deleted ? toRestore : toDelete).push(scoped.id)
    }
    removeBatchIds = toDelete.length > 0 ? toDelete : null
    restoreBatchIds = toRestore.length > 0 ? toRestore : null
  }
  menu.value = {
    x: payload.x,
    y: payload.y,
    rowIndex: payload.row,
    column: payload.column,
    text: payload.selectionText ?? (payload.value === null ? 'NULL' : String(payload.value ?? '')),
    rowId: row.id,
    removeBatchIds,
    restoreBatchIds,
    rowDeleted: row.deleted === true,
    // A null default needs a column the plan renders nullable — a
    // primary member renders NOT NULL whatever its flag says.
    nullable: row.nullable && !row.primary,
    canMoveUp: payload.row > 0 && row.deleted !== true,
    canMoveDown: payload.row < edit.draft.value.length - 1 && row.deleted !== true,
    // The cell-level unstage: the focused cell's field, or every
    // selected cell's field — each included only when the diff says
    // that field is currently staged away from its live value.
    unstageCell: (() => {
      const field = columnToField[payload.column]
      if (!field || selectedRows || row.deleted || row.origin === null) return null
      return edit.changedFieldsByRow.value.get(row.id)?.has(field)
        ? { rowId: row.id, field }
        : null
    })(),
    unstageCellBatch: (() => {
      if (!payload.selection || payload.selection.cells.length === 0) return null
      const batch: Array<{ rowId: number; field: string }> = []
      for (const cell of payload.selection.cells) {
        const field = columnToField[cell.column]
        const scoped = edit.draft.value[cell.row]
        // A brand-new row has no live value to return to — the row
        // revert (stage-delete) is its undo, not the field unstage.
        if (!field || !scoped || scoped.origin === null) continue
        if (edit.changedFieldsByRow.value.get(scoped.id)?.has(field)) {
          batch.push({ rowId: scoped.id, field })
        }
      }
      return batch.length > 0 ? batch : null
    })(),
  }
}

function menuCopy(): void {
  void navigator.clipboard.writeText(menu.value?.text ?? '')
  menu.value = null
}

function menuUnstageCell(): void {
  const cell = menu.value?.unstageCell
  menu.value = null
  if (cell) edit.unstageField(cell.rowId, cell.field)
}

function menuUnstageCellBatch(): void {
  const batch = menu.value?.unstageCellBatch ?? []
  menu.value = null
  for (const { rowId, field } of batch) edit.unstageField(rowId, field)
}

/** Stage a default state from the cell menu — null and the empty
 *  string are the two states plain text cannot spell. */
function menuSetDefault(value: string | null): void {
  const row = edit.draft.value[menu.value?.rowIndex ?? -1]
  if (row) edit.stageField(row.id, 'default', value)
  menu.value = null
}

async function menuPaste(): Promise<void> {
  const target = menu.value
  menu.value = null
  if (!target) return
  try {
    const text = await navigator.clipboard.readText()
    stageText(target.rowIndex, target.column, text)
  } catch {
    // A refused clipboard read stages nothing; the cell keeps its value.
  }
}

function menuAdd(): void {
  if (!editLocked.value) edit.addColumn()
  menu.value = null
}

/** The left edge's tail verb — the same gate as every staging entry. */
function onAddColumn(): void {
  if (!editLocked.value) edit.addColumn()
}

function menuInsert(): void {
  if (menu.value && !editLocked.value) edit.insertColumnBefore(menu.value.rowId)
  menu.value = null
}

function menuRemove(): void {
  if (menu.value?.removeBatchIds) edit.stageDeletes(menu.value.removeBatchIds)
  else if (menu.value) edit.stageDelete(menu.value.rowId)
  menu.value = null
}

function menuRestoreBatch(): void {
  if (menu.value?.restoreBatchIds) edit.unstageDeletes(menu.value.restoreBatchIds)
  menu.value = null
}

function menuMove(direction: -1 | 1): void {
  if (menu.value) withSeatSlide(() => edit.moveRow(menu.value?.rowId ?? 0, direction))
  menu.value = null
}

const planErrorMessage = computed(() =>
  edit.planError.value ? structurePlanErrorMessage(edit.planError.value) : '',
)

// --- apply: the standing preview is the review; submit runs it -----

const applyNotice = ref('')
// The toast's own visibility: closing it hides the announcement, the
// notice keeps its durable strip until the next attempt clears it.
const applyToast = ref(false)

/** The inspector panels on this table are stale the moment a run
 *  landed anything — signal them alongside the editor's own refetch. */
function bumpApplied(): void {
  workspace.bumpStructureApplied({
    connectionId: props.tab.connectionId,
    schema: props.tab.schema,
    table: props.tab.table,
  })
}

/** Submit: apply the live plan (the server reconciles its hash). A
 *  clean run reloads silently; a failed or stopped one announces
 *  through the toast — the reload then shows what actually landed. */
async function applyDraft(): Promise<void> {
  const plan = edit.plan.value
  if (!plan || edit.planning.value || edit.applying.value) return
  applyNotice.value = '' // a stale failure never outlives the retry
  applyToast.value = false
  let result: StructureApplyResult | null = null
  let reason = ''
  let cancelled = false
  try {
    result = await edit.applyPlan(plan)
  } catch (cause) {
    // Drift, cancellation, transport — the run never reported.
    cancelled = cause instanceof RpcError && cause.code === 'query.cancelled'
    reason = cause instanceof RpcError ? rpcErrorMessage(cause) : String(cause)
  }
  // Reload only when the live shape moved: an applied step changed it,
  // and a stopped run's steps may have landed despite the kill. A
  // failed run with nothing applied left the table as it was — the
  // draft survives for the fix-and-retry.
  if (cancelled || (result !== null && result.applied > 0)) {
    bumpApplied()
    void edit.reload()
  }
  const failed = result?.statuses.find((status) => status.status !== 'applied')
  if (reason === '' && !failed) return
  const detail = String(
    failed?.error?.params?.reason ?? failed?.error?.detail ?? t('structure.applyFailedUnknown'),
  )
  applyNotice.value = cancelled
    ? t('structure.applyCancelled')
    : result !== null && result.applied > 0
      ? t('structure.applyPartial', { applied: result.applied, reason: detail })
      : reason !== ''
        ? reason
        : detail
  applyToast.value = true
}

/** Loading and error states hold the editing verbs: after a failed
 *  load the draft is empty, and an add staged against it would plan
 *  dropping every live column. */
const surfaceLocked = computed(() => edit.loading.value || edit.error.value !== '')

/** Every staging verb's gate: a locked surface or a running apply —
 *  edits staged during either are silently discarded by the trailing
 *  reload/rebuild. */
const editLocked = computed(() => surfaceLocked.value || edit.applying.value)

/** The selected row's live column — the attribute form's untouched
 *  baseline (fallback values and staged marks read it). */
function liveColumnOf(row: { origin: string | null }): {
  charset?: string
  collation?: string
  extra?: string
} | null {
  if (row.origin === null) return null
  return edit.original.value.find((column) => column.name === row.origin) ?? null
}

/** The attribute form's stage: the same buffer every grid edit takes —
 *  the plan channel's watch picks it up with the rest. */
function onAttributeStage(
  field: 'auto_increment' | 'invisible' | 'on_update' | 'charset',
  value: string,
): void {
  if (editLocked.value) return
  const row = edit.selectedRow.value
  if (!row) return
  edit.stageField(row.id, field, value)
}

// --- the indexes facet: the secondary indexes as an editable grid -----
// The grid's columns, slot maps, and the text verbs' mappings derive
// from the spec in lib/indexGridColumns — one entry per column.

const indexColumns: ResultColumn[] = INDEX_COLUMN_SPEC.map(
  ({ name }): ResultColumn => ({ name, type: 'text', nullable: true }),
)

const indexColumnToField: Record<string, string> = Object.fromEntries(
  INDEX_COLUMN_SPEC.map(({ name, field }) => [name, field]),
)

const INDEX_KIND_OPTIONS: readonly string[] = ['BTREE', 'HASH', 'FULLTEXT', 'SPATIAL']

/** Fixed widths for the narrow columns (a kind word, a yes/no flag,
 *  a key-parts list); Name and Comment keep the text default. Local
 *  map, not persisted — dragging a header still adjusts it. */
const indexWidthOverrides = ref<Record<string, number>>({
  Kind: 90,
  Unique: 70,
  Columns: 220,
})

/** Header labels — the structure.fields vocabulary's index siblings. */
const indexHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.indexes.name'),
  Kind: t('structure.indexes.kind'),
  Unique: t('structure.indexes.unique'),
  Columns: t('structure.indexes.columns'),
  Comment: t('structure.fields.comment'),
}))

function indexRowOf(row: typeof edit.indexDraft.value[number]): unknown[] {
  const live = edit.originalIndexes.value.find((index) => index.name === row.origin)
  return indexRowValues(row, live)
}

const indexRows = computed(() => edit.indexDraft.value.map(indexRowOf))

const indexDeletedRows = computed(
  () =>
    new Set(
      edit.indexDraft.value
        .map((row, index) => (row.deleted ? index : -1))
        .filter((index) => index >= 0),
    ),
)

const indexChangedCells = computed(() => {
  const changed = new Set<string>()
  edit.indexDraft.value.forEach((row, rowIndex) => {
    const change = edit.indexChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.index.id === row.id) ||
        ((candidate.kind === 'redefine' || candidate.kind === 'rename') &&
          candidate.index.id === row.id),
    )
    if (change && change.kind === 'add') {
      for (let column = 0; column < indexColumns.length; column++) changed.add(`${rowIndex},${column}`)
      return
    }
    if (change && change.kind === 'rename') {
      changed.add(`${rowIndex},0`) // the rename's own cell
      return
    }
    if (change && change.kind === 'redefine') {
      for (const field of change.fields) {
        const column = INDEX_FIELD_COLUMNS[field]
        if (column !== undefined) changed.add(`${rowIndex},${column}`)
      }
    }
  })
  return changed
})

const indexCellEditor: CellEditorFn = (column) => {
  if (column.name === 'Kind') return { kind: 'combobox', options: INDEX_KIND_OPTIONS }
  if (column.name === 'Unique') return { kind: 'checkbox' }
  // The parts cell: a plain text editor with the key-parts popover's
  // action entry (the calendar button's decoration vocabulary).
  if (column.name === 'Columns') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.indexes.editParts') } }
  }
  return null
}

function onIndexEdit(payload: { row: number; column: string; text: string }): void {
  if (editLocked.value) return
  const row = edit.indexDraft.value[payload.row]
  if (!row) return
  const field = indexColumnToField[payload.column]
  if (field) edit.stageIndexField(row.id, field, payload.text)
}

function onIndexToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.indexDraft.value[payload.row]
  if (!row) return
  if (payload.column === 'Unique') {
    const live = edit.originalIndexes.value.find((index) => index.name === row.origin)
    const current = row.unique ?? live?.unique ?? false
    edit.stageIndexField(row.id, 'unique', !current)
  }
}

function onIndexRowDelete(payload: { row: number; selection: SelectionScope | null }): void {
  if (edit.applying.value) return
  if (payload.selection && payload.selection.rows.length > 1) {
    for (const rowIndex of payload.selection.rows) {
      const row = edit.indexDraft.value[rowIndex]
      if (row) edit.stageIndexDelete(row.id)
    }
    return
  }
  const row = edit.indexDraft.value[payload.row]
  if (!row) return
  if (row.deleted) edit.unstageIndexDelete(row.id)
  else edit.stageIndexDelete(row.id)
}

/** The spanning-selection's text verbs mirror the fields facet's; the
 *  column mappings and their clear semantics derive from the grid's
 *  column spec (lib/indexGridColumns). */
function stageIndexText(rowIndex: number, column: string, text: string): void {
  const field = INDEX_TEXT_COLUMNS[column]
  const row = edit.indexDraft.value[rowIndex]
  if (!field || !row || row.deleted) return
  edit.stageIndexField(row.id, field, text)
}

function onIndexSelectionFill(payload: {
  text: string
  selection: { cells: Array<{ row: number; column: number }> }
}): void {
  if (edit.applying.value) return
  for (const { row, column } of payload.selection.cells) {
    stageIndexText(row, indexColumns[column]?.name ?? '', payload.text)
  }
}

function onIndexSelectionClear(payload: {
  selection: { cells: Array<{ row: number; column: number }> }
}): void {
  if (edit.applying.value) return
  for (const { row, column } of payload.selection.cells) {
    const name = indexColumns[column]?.name ?? ''
    const text = INDEX_SELECTION_CLEAR_TEXT[name]
    if (text !== undefined) stageIndexText(row, name, text)
  }
}

function onIndexPaste(event: ClipboardEvent): void {
  if (edit.applying.value) return
  const text = event.clipboardData?.getData('text') ?? ''
  if (!text.includes('\n') && !text.includes('\t')) return
  event.preventDefault()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const anchorRow = indexGridEl.value?.focusedCell?.row ?? 0
  const anchorColumn = indexGridEl.value?.focusedCell?.column ?? 0
  for (const [rowOffset, line] of lines.entries()) {
    let rowIndex = anchorRow + rowOffset
    // The paste extends: lines past the draft's end create a new index
    // each (the insert editor's anchor-paste mind), appended in order.
    if (rowIndex >= edit.indexDraft.value.length) {
      edit.addIndex()
      rowIndex = edit.indexDraft.value.length - 1
    }
    const fields = line.split('\t')
    for (let field = 0; field < fields.length; field++) {
      const slot = anchorColumn + field
      if (slot >= indexColumns.length) break
      const column = indexColumns[slot].name
      if (!INDEX_TEXT_COLUMNS[column]) continue
      stageIndexText(rowIndex, column, fields[field])
    }
  }
}

// --- the index strip's verbs: the fields facet's left-edge vocabulary,
// one delete verb per row plus the tail add; staged deletes restore. ---

const indexGridEl = ref<InstanceType<typeof DataTable> | null>(null)
const indexRowScrollTop = ref(0)

watch(
  () => indexGridEl.value?.viewport,
  (el, _, onCleanup) => {
    if (!el) return
    const sync = (): void => {
      indexRowScrollTop.value = el.scrollTop
    }
    el.addEventListener('scroll', sync, { passive: true })
    onCleanup(() => el.removeEventListener('scroll', sync))
  },
  { immediate: true },
)

function onAddIndex(): void {
  if (!editLocked.value) edit.addIndex()
}

/** The index grid's own cell menu: copy, paste, revert, add, insert,
 *  remove, restore — the fields facet's verbs at index vocabulary. */
const indexMenu = ref<{
  x: number
  y: number
  rowIndex: number
  column: string
  text: string
  rowId: number
  rowDeleted: boolean
  unstageCell: { rowId: number; field: string } | null
  unstageCellBatch: Array<{ rowId: number; field: string }> | null
  /** Draft row ids under a spanning selection, split by state — the
   *  batch verbs ride each bucket (the fields menu's contract). */
  removeBatchIds: number[] | null
  restoreBatchIds: number[] | null
} | null>(null)

/** The key-parts popover: summoned from the cell menu over the Columns
 *  cell; every compose stages into the draft (the plan follows). */
const partsPopover = ref<{
  rowId: number
  cell: { left: number; top: number; right: number; bottom: number }
  text: string
} | null>(null)

/** The parts cell's action entry: the popover summons anchored to the
 *  cell (the combobox list's anchoring mind); every compose stages
 *  into the draft (the plan follows). The entry toggles: the popover's
 *  outside-press guard runs on pointerdown — before this click — so a
 *  short suppression window recognizes "this press just closed it" and
 *  keeps it closed. */
let partsSuppressUntil = 0

function onIndexAction(payload: {
  cell: { left: number; top: number; right: number; bottom: number }
  row: number
  column: string
}): void {
  if (payload.column !== 'Columns') return
  if (partsPopover.value) {
    partsPopover.value = null
    return
  }
  if (performance.now() < partsSuppressUntil) return
  const row = edit.indexDraft.value[payload.row]
  if (!row || row.deleted) return
  partsPopover.value = { rowId: row.id, cell: payload.cell, text: row.partsText }
}

function onPartsCompose(text: string): void {
  const popover = partsPopover.value
  if (popover) edit.stageIndexField(popover.rowId, 'parts', text)
}

function onPartsClose(): void {
  partsPopover.value = null
  partsSuppressUntil = performance.now() + 150
}

function onIndexMenu(payload: {
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
}): void {
  if (editLocked.value) return
  const row = edit.indexDraft.value[payload.row]
  if (!row) return
  // The cell-level unstage: the focused cell's field, or every
  // selected cell's field — each included only when the diff says
  // that field is currently staged away from its live value (new
  // rows have no live to return to).
  const changedFieldsFor = (rowId: number): Set<string> => {
    for (const change of edit.indexChanges.value) {
      if ((change.kind === 'redefine' || change.kind === 'rename') && change.index.id === rowId) {
        return new Set(change.kind === 'rename' ? ['name'] : change.fields)
      }
    }
    return new Set()
  }
  const selectedRows =
    payload.selection && payload.selection.rows.length > 1 ? payload.selection.rows : null
  const unstageCellBatch: Array<{ rowId: number; field: string }> = []
  if (payload.selection && payload.selection.cells.length > 0) {
    for (const cell of payload.selection.cells) {
      const field = INDEX_TEXT_COLUMNS[cell.column]
      const scoped = edit.indexDraft.value[cell.row]
      if (!field || !scoped || scoped.origin === null) continue
      if (changedFieldsFor(scoped.id).has(field)) {
        unstageCellBatch.push({ rowId: scoped.id, field })
      }
    }
  }
  const cellField = INDEX_TEXT_COLUMNS[payload.column]
  const unstageCell =
    cellField && !selectedRows && !row.deleted && row.origin !== null &&
    changedFieldsFor(row.id).has(cellField)
      ? { rowId: row.id, field: cellField }
      : null
  let removeBatchIds: number[] | null = null
  let restoreBatchIds: number[] | null = null
  if (selectedRows) {
    const toDelete: number[] = []
    const toRestore: number[] = []
    for (const rowIndex of selectedRows) {
      const scoped = edit.indexDraft.value[rowIndex]
      if (!scoped) continue
      ;(scoped.deleted ? toRestore : toDelete).push(scoped.id)
    }
    removeBatchIds = toDelete.length > 0 ? toDelete : null
    restoreBatchIds = toRestore.length > 0 ? toRestore : null
  }
  indexMenu.value = {
    x: payload.x,
    y: payload.y,
    rowIndex: payload.row,
    column: payload.column,
    text: payload.selectionText ?? (payload.value === null ? 'NULL' : String(payload.value ?? '')),
    rowId: row.id,
    rowDeleted: row.deleted === true,
    unstageCell,
    unstageCellBatch: unstageCellBatch.length > 0 ? unstageCellBatch : null,
    removeBatchIds,
    restoreBatchIds,
  }
}

function indexMenuCopy(): void {
  void navigator.clipboard.writeText(indexMenu.value?.text ?? '')
  indexMenu.value = null
}

function indexMenuUnstageCell(): void {
  const cell = indexMenu.value?.unstageCell
  indexMenu.value = null
  if (cell) edit.unstageIndexField(cell.rowId, cell.field)
}

function indexMenuUnstageCellBatch(): void {
  const batch = indexMenu.value?.unstageCellBatch ?? []
  indexMenu.value = null
  for (const { rowId, field } of batch) edit.unstageIndexField(rowId, field)
}

function indexMenuRemoveBatch(): void {
  const ids = indexMenu.value?.removeBatchIds ?? []
  indexMenu.value = null
  for (const id of ids) edit.stageIndexDelete(id)
}

function indexMenuRestoreBatch(): void {
  const ids = indexMenu.value?.restoreBatchIds ?? []
  indexMenu.value = null
  for (const id of ids) edit.unstageIndexDelete(id)
}

async function indexMenuPaste(): Promise<void> {
  const target = indexMenu.value
  indexMenu.value = null
  if (!target) return
  try {
    const text = await navigator.clipboard.readText()
    const row = edit.indexDraft.value[target.rowIndex]
    const field = indexColumnToField[target.column]
    if (row && field) edit.stageIndexField(row.id, field, text)
  } catch {
    // A refused clipboard read stages nothing; the cell keeps its value.
  }
}

function indexMenuAdd(): void {
  if (!editLocked.value) edit.addIndex()
  indexMenu.value = null
}

function indexMenuInsert(): void {
  if (indexMenu.value && !editLocked.value) edit.insertIndexBefore(indexMenu.value.rowId)
  indexMenu.value = null
}

function indexMenuRemove(): void {
  if (indexMenu.value) edit.stageIndexDelete(indexMenu.value.rowId)
  indexMenu.value = null
}

function indexMenuRestore(): void {
  if (indexMenu.value) edit.unstageIndexDelete(indexMenu.value.rowId)
  indexMenu.value = null
}

</script>

<template>
  <!-- The canvas/document split is the glance-level difference from
       the data tab: there the grid fills the whole pane, here the
       editor is one bordered document card floating on a background
       canvas — designing a table reads as editing a document, not
       browsing a data surface. -->
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-background p-3"
    :class="edit.applying.value ? 'cursor-progress' : ''"
  >
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-card">
      <!-- the editor's toolbar: the commit group on the left (apply,
           then revert-all, the staged count riding beside; a running
           apply spins the apply verb and the stop verb takes the
           revert-all seat — same geometry, no reflow). The row verbs
           (add, remove) live on the grid's left edge strip, where the
           eye already is -->
      <div class="flex h-8 shrink-0 items-center gap-0.5 border-b border-border px-2">
        <UiButton
          class="h-6"
          :variant="edit.dirtyCount.value > 0 ? 'primary' : 'ghost'"
          size="sm"
          :loading="edit.applying.value"
          :disabled="surfaceLocked || edit.dirtyCount.value === 0 || edit.plan.value === null || edit.planning.value || edit.applying.value"
          @click="applyDraft"
        >
          <Check v-if="!edit.applying.value" class="size-3" />
          {{ t('edit.apply') }}
        </UiButton>
        <UiButton
          v-if="edit.applying.value"
          variant="ghost"
          size="sm"
          class="h-6 text-error-text"
          @click="edit.cancelApply()"
        >
          <CircleStop class="size-3" />
          {{ t('workspace.stop') }}
        </UiButton>
        <UiButton
          v-else
          variant="ghost"
          size="sm"
          class="h-6"
          :class="edit.dirtyCount.value > 0 ? 'text-error-text' : ''"
          :disabled="surfaceLocked || edit.dirtyCount.value === 0"
          @click="edit.resetAll()"
        >
          <Undo2 class="size-2.5" />
          {{ t('edit.discard') }}
        </UiButton>
        <span
          v-if="edit.dirtyCount.value > 0"
          class="ml-1.5 font-mono text-2xs font-medium text-foreground"
        >
          {{ t('structure.changes', { count: edit.dirtyCount.value }) }}
        </span>
      </div>

      <!-- section strip: the inspector's sub-view vocabulary (quiet
           pills, accent on the active one); a running apply pins the
           panel below the toolbar inert (pointer-events off, the
           cursor carries the progress word) -->
      <div
        class="flex h-7 shrink-0 items-center gap-1 px-2"
        :class="edit.applying.value ? 'pointer-events-none' : ''"
      >
        <button
          v-for="section in sections"
          :key="section"
          class="flex h-5 cursor-pointer items-center rounded px-2 text-2xs"
          :class="
            activeSection === section
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          @click="activeSection = section"
        >
          {{ t(`structure.tabs.${section}`) }}
        </button>
      </div>

      <!-- upper band: the facet's main content (the working list) — the
           body of the tab, always open -->
      <div
        class="flex min-h-0 flex-1 flex-col"
        :class="edit.applying.value ? 'pointer-events-none' : ''"
      >
        <UiStatePanel
          v-if="activeSection === 'fields' && edit.error.value"
          :message="edit.error.value"
          tone="error"
          mono
          :action-label="t('workspace.refresh')"
          @action="void edit.load()"
        />
        <!-- The grid stays mounted across a reload (its stale draft
             keeps the seat warm — no unmount/remount flash); the slow
             load paints over it, the fast one swaps data in place. -->
        <div
          v-else-if="activeSection === 'fields'"
          class="relative flex min-h-0 flex-1 flex-col"
          @paste="onGridPaste"
        >
          <DataTable
            ref="gridEl"
            :columns="structureColumns"
            :rows="structureRows"
            :editable="!editLocked"
            :cell-editor="structureCellEditor"
            :cell-icon="structureCellIcon"
            :header-labels="structureHeaderLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="changedCells"
            :deleted-rows="deletedRows"
            :moved-rows="movedRows"
            :data-epoch="edit.structureEpoch.value"
            :width-overrides="widthOverrides"
            :bottom-pad="ROW_HEIGHT"
            :row-grip="t('structure.dragRow')"
            @update-width-overrides="widthOverrides = $event"
            @grip-press="onGripPress"
            @cell-edit="onGridEdit"
            @cell-toggle="onGridToggle"
            @cell-focus="onGridFocus"
            @cell-menu="onGridMenu"
            @row-delete="onGridRowDelete"
            @selection-fill="onGridSelectionFill"
            @selection-clear="onGridSelectionClear"
          />
          <UiOverlay v-if="loadingPaint" class="text-xs text-muted-foreground">
            {{ t('workspace.loading') }}
          </UiOverlay>
          <!-- the left edge strip: one remove verb per row (the insert
               editor's row-verbs vocabulary — the bin stages the
               delete, the undo restores, the cell menu's same words),
               the add verb riding the tail; the seat verb lives in the
               grid's trailing grip column. The grid carries a one-row
               bottom pad so the scrolled-to-bottom tail verb row comes
               into view — the grid's own scroll height ends at its
               last row. The outer box clips below the grid's header;
               the inner column translates with the vertical scroll;
               pointer events pass through except on buttons -->
          <div
            class="pointer-events-none absolute bottom-0 left-0 top-0 z-30 w-6 overflow-hidden border-r border-border"
            :style="{ marginTop: gridEl?.headerHeight ?? '1.75rem' }"
          >
            <div
              class="flex flex-col bg-card"
              :style="{ transform: `translateY(${-rowScrollTop}px)` }"
            >
              <div
                v-for="row in edit.draft.value"
                :key="row.id"
                class="flex items-center justify-center"
                :style="{ height: ROW_HEIGHT + 'px' }"
              >
                <!-- the verb follows the row's state: a staged-deleted
                     row carries the restore, its tint carries the
                     warning -->
                <button
                  class="pointer-events-auto flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
                  :class="row.deleted ? 'text-warning-text/70' : ''"
                  :disabled="editLocked"
                  :title="
                    row.deleted
                      ? t('structure.undeleteField')
                      : t('structure.menu.removeField')
                  "
                  @click="row.deleted ? edit.unstageDelete(row.id) : edit.stageDelete(row.id)"
                >
                  <Undo2 v-if="row.deleted" class="size-2.5" />
                  <Trash2 v-else class="size-2.5" />
                </button>
              </div>
              <div class="flex items-center justify-center" :style="{ height: ROW_HEIGHT + 'px' }">
                <button
                  class="pointer-events-auto rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
                  :disabled="editLocked"
                  :title="t('structure.addColumn')"
                  @click="onAddColumn"
                >
                  <Plus class="size-2.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <!-- the options facet: table-level attributes as a vertical
             form — the table comment's home (a low-frequency edit
             that doesn't earn a permanent band); the remaining
             attributes arrive with their batch -->
        <div
          v-else-if="activeSection === 'options'"
          class="flex flex-1 flex-col gap-1.5 overflow-auto p-3"
        >
          <span class="text-2xs text-muted-foreground">
            {{ t('structure.shared.tableComment') }}
          </span>
          <div class="flex max-w-lg items-center rounded border border-border bg-card px-2">
            <input
              v-model="edit.tableComment.value"
              class="h-6 w-full bg-transparent font-mono text-data text-foreground outline-none"
            />
          </div>
          <p class="mt-2 text-3xs text-muted-foreground">{{ t('structure.comingSoon') }}</p>
        </div>
        <!-- the indexes facet: the secondary indexes as an editable
             grid — the fields facet's verbs at index vocabulary (the
             left-edge delete/tail-add, the cell menu); PRIMARY is not
             a row here (the fields face's key marks carry it) -->
        <div v-else-if="activeSection === 'indexes'" class="relative flex min-h-0 flex-1 flex-col">
          <DataTable
            ref="indexGridEl"
            :columns="indexColumns"
            :rows="indexRows"
            :editable="!editLocked"
            :cell-editor="indexCellEditor"
            :header-labels="indexHeaderLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="indexChangedCells"
            :deleted-rows="indexDeletedRows"
            :data-epoch="edit.structureEpoch.value"
            :width-overrides="indexWidthOverrides"
            :bottom-pad="ROW_HEIGHT"
            @update-width-overrides="indexWidthOverrides = $event"
            @cell-edit="onIndexEdit"
            @cell-toggle="onIndexToggle"
            @cell-action="onIndexAction"
            @cell-menu="onIndexMenu"
            @row-delete="onIndexRowDelete"
            @selection-fill="onIndexSelectionFill"
            @selection-clear="onIndexSelectionClear"
            @paste="onIndexPaste"
          />
          <!-- the index strip: same geometry and vocabulary as the
               fields facet's (Trash2 stages the delete, Undo2
               restores, the tail Plus adds) -->
          <div
            class="pointer-events-none absolute bottom-0 left-0 top-0 z-30 w-6 overflow-hidden border-r border-border"
            :style="{ marginTop: indexGridEl?.headerHeight ?? '1.75rem' }"
          >
            <div
              class="flex flex-col bg-card"
              :style="{ transform: `translateY(${-indexRowScrollTop}px)` }"
            >
              <div
                v-for="row in edit.indexDraft.value"
                :key="row.id"
                class="flex items-center justify-center"
                :style="{ height: ROW_HEIGHT + 'px' }"
              >
                <button
                  class="pointer-events-auto flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
                  :class="row.deleted ? 'text-warning-text/70' : ''"
                  :disabled="editLocked"
                  :title="
                    row.deleted
                      ? t('structure.undeleteIndex')
                      : t('structure.menu.removeIndex')
                  "
                  @click="row.deleted ? edit.unstageIndexDelete(row.id) : edit.stageIndexDelete(row.id)"
                >
                  <Undo2 v-if="row.deleted" class="size-2.5" />
                  <Trash2 v-else class="size-2.5" />
                </button>
              </div>
              <div class="flex items-center justify-center" :style="{ height: ROW_HEIGHT + 'px' }">
                <button
                  class="pointer-events-auto rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
                  :disabled="editLocked"
                  :title="t('structure.addIndex')"
                  @click="onAddIndex"
                >
                  <Plus class="size-2.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <!-- the other facets are placeholders until their batches land -->
        <div v-else class="flex flex-1 items-center justify-center">
          <p class="text-3xs text-muted-foreground">{{ t('structure.comingSoon') }}</p>
        </div>
      </div>

      <!-- middle band: the selected column's rare attributes as a
           vertical form — the strip band's new tenant (the mirror grid
           retired: the common attributes' wide editor is the main
           grid's own cells now). Blocks appear by the row's type
           family; nothing selected renders nothing. Stages ride the
           same buffer every grid edit takes, so the plan follows. -->
      <StructureAttributeForm
        v-if="activeSection === 'fields' && edit.selectedRow.value"
        data-structure-strip
        class="shrink-0 border-t border-border bg-muted/40"
        :row="edit.selectedRow.value"
        :live="liveColumnOf(edit.selectedRow.value)"
        :disabled="editLocked"
        @stage="onAttributeStage"
      />
      <!-- lower band: the staged-SQL preview — the plan as one
           highlighted document (selection crosses statements the way a
           code editor's does), risk counts riding under it. The panel
           box is always there; empty is empty, not a caption. Title
           and verbs align to the grid's first data cell border -->
      <div ref="previewBand" class="flex shrink-0 flex-col bg-muted/40">
        <UiResizeHandle
          direction="row"
          class="shrink-0"
          @mousedown.prevent="onPreviewResizeStart"
        />
        <div
          class="flex min-h-0 flex-col overflow-hidden"
          :style="{ height: previewHeight + 'px' }"
        >
          <div class="flex h-6 shrink-0 items-center gap-1 border-b border-border/60 px-2">
            <span class="text-2xs font-medium text-muted-foreground">
              {{ t('structure.shared.sqlPreview') }}
              <span v-if="edit.planning.value"> · {{ t('structure.updating') }}</span>
            </span>
            <UiIconButton
              :icon="Copy"
              :title="t('cellMenu.copy')"
              :disabled="previewSql === ''"
              @click="copyPreview"
            />
          </div>
          <!-- The last run's outcome, durable and selectable — the
               toast announces, this strip keeps (the data grid's
               footer readout, mirrored). -->
          <div v-if="applyNotice" class="flex h-6 shrink-0 items-center px-2">
            <span
              class="min-w-0 flex-1 cursor-text truncate font-mono text-2xs text-error-text select-text"
              :title="applyNotice"
            >{{ applyNotice }}</span>
          </div>
          <p
            v-if="planErrorMessage"
            class="mx-3 mb-2 min-h-0 flex-1 overflow-auto break-all font-mono text-2xs leading-relaxed text-error-text"
          >
            {{ planErrorMessage }}
          </p>
          <!-- The reader stays mounted across replans (the title's
               updating note is the busy word); swapping it for a
               caption remounts CodeMirror on every debounced edit.
               The host is the flex child that owns the height; the
               reader itself must know its box (h-full) or its
               scroller grows with the document and the band can
               never scroll. -->
          <div v-else class="mx-3 mb-2 min-h-0 flex-1 overflow-hidden rounded border border-border bg-card">
            <SqlTextView
              :text="previewSql"
              size-class="h-full text-2xs text-foreground"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- the editor's own cell verbs: clipboard, the row-level undo,
         and the row's seat verbs (add above, remove, move) -->
    <UiPopoverMenu :open="!!menu" :x="menu?.x ?? 0" :y="menu?.y ?? 0" @close="menu = null">
      <template v-if="menu">
        <UiPopoverItem @click="menuCopy">
          <Copy class="size-2.5 shrink-0" />
          {{ t('cellMenu.copy') }}
        </UiPopoverItem>
        <UiPopoverItem @click="menuPaste">
          <ClipboardPaste class="size-2.5 shrink-0" />
          {{ t('structure.menu.paste') }}
        </UiPopoverItem>
        <UiPopoverItem
          v-if="menu.column === 'Default' && menu.nullable && !menu.rowDeleted"
          @click="menuSetDefault(null)"
        >
          <CircleOff class="size-2.5 shrink-0" />
          {{ t('cellMenu.setNull') }}
        </UiPopoverItem>
        <UiPopoverItem
          v-if="menu.column === 'Default' && !menu.rowDeleted"
          @click="menuSetDefault('')"
        >
          <Quote class="size-2.5 shrink-0" />
          {{ t('cellMenu.setEmptyString') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="menu.unstageCell" @click="menuUnstageCell">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.revertCell') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="menu.unstageCellBatch" @click="menuUnstageCellBatch">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.revertCells', { count: menu.unstageCellBatch.length }) }}
        </UiPopoverItem>
        <UiPopoverItem @click="menuAdd">
          <Plus class="size-2.5 shrink-0" />
          {{ t('structure.menu.addField') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="!menu.rowDeleted" @click="menuInsert">
          <CornerDownRight class="size-2.5 shrink-0" />
          {{ t('structure.menu.insertField') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="!menu.rowDeleted" @click="menuRemove">
          <Trash2 class="size-2.5 shrink-0" />
          {{
            menu.removeBatchIds
              ? t('structure.menu.removeFields', { count: menu.removeBatchIds.length })
              : t('structure.menu.removeField')
          }}
        </UiPopoverItem>
        <UiPopoverItem v-if="menu.restoreBatchIds" @click="menuRestoreBatch">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.restoreFields', { count: menu.restoreBatchIds.length }) }}
        </UiPopoverItem>
        <UiPopoverItem :disabled="!menu.canMoveUp" @click="menuMove(-1)">
          <ArrowUp class="size-2.5 shrink-0" />
          {{ t('structure.menu.moveUp') }}
        </UiPopoverItem>
        <UiPopoverItem :disabled="!menu.canMoveDown" @click="menuMove(1)">
          <ArrowDown class="size-2.5 shrink-0" />
          {{ t('structure.menu.moveDown') }}
        </UiPopoverItem>
      </template>
    </UiPopoverMenu>

    <!-- the index grid's cell verbs: the fields menu's shared vocabulary
         (clipboard, revert, add/insert/remove/restore) at index words -->
    <UiPopoverMenu :open="!!indexMenu" :x="indexMenu?.x ?? 0" :y="indexMenu?.y ?? 0" @close="indexMenu = null">
      <template v-if="indexMenu">
        <UiPopoverItem @click="indexMenuCopy">
          <Copy class="size-2.5 shrink-0" />
          {{ t('cellMenu.copy') }}
        </UiPopoverItem>
        <UiPopoverItem @click="indexMenuPaste">
          <ClipboardPaste class="size-2.5 shrink-0" />
          {{ t('structure.menu.paste') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="indexMenu.unstageCell" @click="indexMenuUnstageCell">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.revertCell') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="indexMenu.unstageCellBatch" @click="indexMenuUnstageCellBatch">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.revertCells', { count: indexMenu.unstageCellBatch.length }) }}
        </UiPopoverItem>
        <UiPopoverItem v-if="indexMenu.removeBatchIds" @click="indexMenuRemoveBatch">
          <Trash2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.removeIndexes', { count: indexMenu.removeBatchIds.length }) }}
        </UiPopoverItem>
        <UiPopoverItem v-if="indexMenu.restoreBatchIds" @click="indexMenuRestoreBatch">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.restoreIndexes', { count: indexMenu.restoreBatchIds.length }) }}
        </UiPopoverItem>
        <UiPopoverItem @click="indexMenuAdd">
          <Plus class="size-2.5 shrink-0" />
          {{ t('structure.menu.addIndex') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="!indexMenu.rowDeleted" @click="indexMenuInsert">
          <CornerDownRight class="size-2.5 shrink-0" />
          {{ t('structure.menu.insertIndex') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="!indexMenu.rowDeleted" @click="indexMenuRemove">
          <Trash2 class="size-2.5 shrink-0" />
          {{ t('structure.menu.removeIndex') }}
        </UiPopoverItem>
        <UiPopoverItem v-if="indexMenu.rowDeleted" @click="indexMenuRestore">
          <Undo2 class="size-2.5 shrink-0" />
          {{ t('structure.undeleteIndex') }}
        </UiPopoverItem>
      </template>
    </UiPopoverMenu>

    <!-- the key-parts popover: composes straight into the draft (the
         plan follows); closed by an outside press or Escape -->
    <IndexPartsPopover
      v-if="partsPopover"
      :text="partsPopover.text"
      :columns="edit.original.value.map((candidate) => candidate.name)"
      :anchor="partsPopover.cell"
      @compose="onPartsCompose"
      @close="onPartsClose"
    />

    <!-- apply failure: transient announcement; the reload keeps the
         grid on what actually landed -->
    <UiToast v-if="applyToast" :message="applyNotice" @close="applyToast = false" />
  </div>
</template>
