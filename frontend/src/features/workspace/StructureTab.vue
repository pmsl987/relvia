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
import { createDraftChannel, type IdentityRowRef } from '@/components/data/draft-grid/channel'
import { useDraftPaste } from '@/components/data/draft-grid/paste'
import DraftCellMenu from '@/components/data/draft-grid/DraftCellMenu.vue'
import { useDraftMenu, type MenuIO, type MenuItem, type MenuScope } from '@/components/data/draft-grid/menu'
import {
  useDraftClear,
  useDraftFill,
  useDraftRowDelete,
  type ClearPayload,
  type FillPayload,
  type RowDeletePayload,
} from '@/components/data/draft-grid/verbs'
import IndexPartsPopover from './IndexPartsPopover.vue'
import StructureAttributeForm from './StructureAttributeForm.vue'
import { ROW_HEIGHT } from '@/components/data/columnSizing'
import { seatMoves, seatTargetAt } from '@/components/data/rowMotion'
import SqlTextView from './SqlTextView.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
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

const draftChannel = createDraftChannel()

const fieldsRowRef = (rowIndex: number): IdentityRowRef<number> | null => {
  const row = edit.draft.value[rowIndex]
  return row ? { kind: 'identity', rowId: row.id } : null
}

/** Ctrl/Cmd+Delete and the menu's delete share this — the keyboard
 *  batch-stages a spanning selection; on a single row it toggles
 *  (the data grid's mind: the second press undoes). */
const runFieldsRowDelete = useDraftRowDelete(() => ({
  rowIdAt: (rowIndex) => fieldsRowRef(rowIndex)?.rowId ?? null,
  deleteOne: (id) => edit.stageDelete(id),
  restoreOne: (id) => edit.unstageDelete(id),
  deletedOf: (id) => edit.draft.value.find((row) => row.id === id)?.deleted === true,
  deleteMany: (ids) => edit.stageDeletes(ids),
}))

function onGridRowDelete(payload: RowDeletePayload): void {
  if (edit.applying.value) return
  runFieldsRowDelete(payload)
}

const runFieldsPaste = useDraftPaste(
  () => ({
    columnCount: structureColumns.length,
    resolveRow: fieldsRowRef,
    textFieldAt: (slot) => {
      const column = structureColumns[slot]?.name
      return column !== undefined && columnToField[column] !== undefined ? column : null
    },
    stage: (_row, rowIndex, field, text) => stageText(rowIndex, field, text),
  }),
  draftChannel,
  () => ({
    row: gridEl.value?.focusedCell?.row ?? 0,
    slot: gridEl.value?.focusedCell?.column ?? 0,
  }),
)

/** Structured paste — the data grid's contract: text carrying tabs or
 *  newlines fills cell by cell from the focused cell (top-left when
 *  nothing holds focus), clamped to the draft's rows and the grid's
 *  columns; a plain single value stays with the input's native paste.
 *  The read-only Key column consumes its field without staging, so a
 *  whole-row copy from a tabular source keeps its column alignment. */
function onGridPaste(event: ClipboardEvent): void {
  if (edit.applying.value) return
  // The paste replaced the focused cell's content; its edit session
  // would clobber the staged values on blur — the draft is dead text.
  if (runFieldsPaste(event).staged > 0) gridEl.value?.cancelEdit()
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

const runFieldsFill = useDraftFill(
  () => ({
    resolveRow: fieldsRowRef,
    fieldAt: (column) => structureColumns[column]?.name ?? null,
    stage: (_row, rowIndex, field, text) => stageText(rowIndex, field, text),
  }),
  draftChannel,
)

const runFieldsClear = useDraftClear(
  () => ({
    resolveRow: fieldsRowRef,
    fieldAt: (column) => structureColumns[column]?.name ?? null,
    clearAt: (column) => {
      const name = structureColumns[column]?.name
      return name !== undefined && SELECTION_CLEAR_TEXT[name] !== undefined ? '' : null
    },
    stage: (_row, rowIndex, field, text) => stageText(rowIndex, field, text),
  }),
  draftChannel,
)

function onGridSelectionFill(payload: FillPayload): void {
  if (edit.applying.value) return
  runFieldsFill(payload)
}

function onGridSelectionClear(payload: ClearPayload): void {
  if (edit.applying.value) return
  runFieldsClear(payload)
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

const fieldsMenuIO: MenuIO = {
  locked: () => editLocked.value,
  rowAt: (rowIndex) => {
    const row = edit.draft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  columnNameAt: (slot) => structureColumns[slot]?.name ?? null,
  fieldOf: (column) => columnToField[column] ?? null,
  stagedFieldsOf: (rowId) => edit.changedFieldsByRow.value.get(rowId) ?? new Set(),
}

const { scope: menu, open: onGridMenu } = useDraftMenu(fieldsMenuIO)

/** The cell's text staged from the clipboard. */
async function menuPasteIntoCell(scope: MenuScope): Promise<void> {
  try {
    stageText(scope.rowIndex, scope.column, await navigator.clipboard.readText())
  } catch {
    // A refused clipboard read stages nothing; the cell keeps its value.
  }
}

/** A null default needs a column the plan renders nullable — a
 *  primary member renders NOT NULL whatever its flag says. */
function defaultCellWritable(scope: MenuScope): boolean {
  const row = edit.draft.value[scope.rowIndex]
  return !!row && row.nullable && !row.primary
}

/** Stage a default state from the cell menu — null and the empty
 *  string are the two states plain text cannot spell. */
function menuStageDefault(rowIndex: number, value: string | null): void {
  const row = edit.draft.value[rowIndex]
  if (row) edit.stageField(row.id, 'default', value)
}

const fieldsMenuItems: MenuItem[] = [
  {
    verb: 'cellMenu.copy',
    icon: Copy,
    label: () => t('cellMenu.copy'),
    run: (scope) => {
      void navigator.clipboard.writeText(scope.text)
    },
  },
  {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    label: () => t('structure.menu.paste'),
    run: (scope) => {
      void menuPasteIntoCell(scope)
    },
  },
  {
    verb: 'cellMenu.setNull',
    icon: CircleOff,
    visible: (scope) => scope.column === 'Default' && defaultCellWritable(scope) && !scope.rowDeleted,
    label: () => t('cellMenu.setNull'),
    run: (scope) => menuStageDefault(scope.rowIndex, null),
  },
  {
    verb: 'cellMenu.setEmptyString',
    icon: Quote,
    visible: (scope) => scope.column === 'Default' && !scope.rowDeleted,
    label: () => t('cellMenu.setEmptyString'),
    run: (scope) => menuStageDefault(scope.rowIndex, ''),
  },
  {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (scope) => scope.unstageCell !== null,
    label: () => t('structure.menu.revertCell'),
    run: (scope) => {
      if (scope.unstageCell) edit.unstageField(scope.unstageCell.rowId, scope.unstageCell.field)
    },
  },
  {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (scope) => scope.unstageCellBatch !== null,
    label: (scope) => t('structure.menu.revertCells', { count: scope.unstageCellBatch?.length ?? 0 }),
    run: (scope) => {
      for (const cell of scope.unstageCellBatch ?? []) edit.unstageField(cell.rowId, cell.field)
    },
  },
  {
    verb: 'structure.menu.addField',
    icon: Plus,
    label: () => t('structure.menu.addField'),
    run: () => {
      if (!editLocked.value) edit.addColumn()
    },
  },
  {
    verb: 'structure.menu.insertField',
    icon: CornerDownRight,
    visible: (scope) => !scope.rowDeleted,
    label: () => t('structure.menu.insertField'),
    run: (scope) => {
      if (!editLocked.value) edit.insertColumnBefore(scope.rowId)
    },
  },
  {
    verb: 'structure.menu.removeField',
    icon: Trash2,
    visible: (scope) => !scope.rowDeleted,
    label: (scope) =>
      scope.removeBatchIds
        ? t('structure.menu.removeFields', { count: scope.removeBatchIds.length })
        : t('structure.menu.removeField'),
    run: (scope) => {
      if (scope.removeBatchIds) edit.stageDeletes(scope.removeBatchIds)
      else edit.stageDelete(scope.rowId)
    },
  },
  {
    verb: 'structure.menu.restoreFields',
    icon: Undo2,
    visible: (scope) => scope.restoreBatchIds !== null,
    label: (scope) => t('structure.menu.restoreFields', { count: scope.restoreBatchIds?.length ?? 0 }),
    run: (scope) => {
      if (scope.restoreBatchIds) edit.unstageDeletes(scope.restoreBatchIds)
    },
  },
  {
    verb: 'structure.menu.moveUp',
    icon: ArrowUp,
    label: () => t('structure.menu.moveUp'),
    disabled: (scope) => !(scope.rowIndex > 0 && !scope.rowDeleted),
    run: (scope) => withSeatSlide(() => edit.moveRow(scope.rowId, -1)),
  },
  {
    verb: 'structure.menu.moveDown',
    icon: ArrowDown,
    label: () => t('structure.menu.moveDown'),
    disabled: (scope) => !(scope.rowIndex < edit.draft.value.length - 1 && !scope.rowDeleted),
    run: (scope) => withSeatSlide(() => edit.moveRow(scope.rowId, 1)),
  },
]

/** The left edge's tail verb — the same gate as every staging entry. */
function onAddColumn(): void {
  if (!editLocked.value) edit.addColumn()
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

const indexRowRef = (rowIndex: number): IdentityRowRef<number> | null => {
  const row = edit.indexDraft.value[rowIndex]
  return row ? { kind: 'identity', rowId: row.id } : null
}

const runIndexRowDelete = useDraftRowDelete(() => ({
  rowIdAt: (rowIndex) => indexRowRef(rowIndex)?.rowId ?? null,
  deleteOne: (id) => edit.stageIndexDelete(id),
  restoreOne: (id) => edit.unstageIndexDelete(id),
  deletedOf: (id) => edit.indexDraft.value.find((row) => row.id === id)?.deleted === true,
  deleteMany: (ids) => {
    for (const id of ids) edit.stageIndexDelete(id)
  },
}))

function onIndexRowDelete(payload: RowDeletePayload): void {
  if (edit.applying.value) return
  runIndexRowDelete(payload)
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

const runIndexFill = useDraftFill(
  () => ({
    resolveRow: indexRowRef,
    fieldAt: (column) => {
      const name = indexColumns[column]?.name
      return name !== undefined && INDEX_TEXT_COLUMNS[name] !== undefined ? name : null
    },
    stage: (_row, rowIndex, field, text) => stageIndexText(rowIndex, field, text),
  }),
  draftChannel,
)

const runIndexClear = useDraftClear(
  () => ({
    resolveRow: indexRowRef,
    fieldAt: (column) => {
      const name = indexColumns[column]?.name
      return name !== undefined && INDEX_TEXT_COLUMNS[name] !== undefined ? name : null
    },
    clearAt: (column) => {
      const name = indexColumns[column]?.name
      return name !== undefined && INDEX_SELECTION_CLEAR_TEXT[name] !== undefined ? '' : null
    },
    stage: (_row, rowIndex, field, text) => stageIndexText(rowIndex, field, text),
  }),
  draftChannel,
)

function onIndexSelectionFill(payload: FillPayload): void {
  if (edit.applying.value) return
  runIndexFill(payload)
}

function onIndexSelectionClear(payload: ClearPayload): void {
  if (edit.applying.value) return
  runIndexClear(payload)
}

const runIndexPaste = useDraftPaste(
  () => ({
    columnCount: indexColumns.length,
    // The paste extends: lines past the draft's end create a new index
    // each (the insert editor's anchor-paste mind), appended in order.
    resolveRow: (index) => {
      const existing = edit.indexDraft.value[index]
      if (existing) return { kind: 'identity', rowId: existing.id }
      edit.addIndex()
      const grown = edit.indexDraft.value[edit.indexDraft.value.length - 1]
      return grown ? { kind: 'identity', rowId: grown.id } : null
    },
    textFieldAt: (slot) => {
      const column = indexColumns[slot]?.name
      return column !== undefined && INDEX_TEXT_COLUMNS[column] !== undefined ? column : null
    },
    stage: (_row, rowIndex, field, text) => stageIndexText(rowIndex, field, text),
  }),
  draftChannel,
  () => ({
    row: indexGridEl.value?.focusedCell?.row ?? 0,
    slot: indexGridEl.value?.focusedCell?.column ?? 0,
  }),
)

function onIndexPaste(event: ClipboardEvent): void {
  if (edit.applying.value) return
  runIndexPaste(event)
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

/** The row's staged-away index fields, from the index diff (a rename
 *  stages the name cell alone). */
function stagedIndexFields(rowId: number): Set<string> {
  for (const change of edit.indexChanges.value) {
    if ((change.kind === 'redefine' || change.kind === 'rename') && change.index.id === rowId) {
      return new Set(change.kind === 'rename' ? ['name'] : change.fields)
    }
  }
  return new Set()
}

const indexMenuIO: MenuIO = {
  locked: () => editLocked.value,
  rowAt: (rowIndex) => {
    const row = edit.indexDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  columnNameAt: (slot) => indexColumns[slot]?.name ?? null,
  fieldOf: (column) => INDEX_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedIndexFields,
}

const { scope: indexMenu, open: onIndexMenu } = useDraftMenu(indexMenuIO)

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

/** The cell's text staged from the clipboard. */
async function indexPasteIntoCell(scope: MenuScope): Promise<void> {
  try {
    const row = edit.indexDraft.value[scope.rowIndex]
    const field = indexColumnToField[scope.column]
    if (row && field) edit.stageIndexField(row.id, field, await navigator.clipboard.readText())
  } catch {
    // A refused clipboard read stages nothing; the cell keeps its value.
  }
}

const indexMenuItems: MenuItem[] = [
  {
    verb: 'cellMenu.copy',
    icon: Copy,
    label: () => t('cellMenu.copy'),
    run: (scope) => {
      void navigator.clipboard.writeText(scope.text)
    },
  },
  {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    label: () => t('structure.menu.paste'),
    run: (scope) => {
      void indexPasteIntoCell(scope)
    },
  },
  {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (scope) => scope.unstageCell !== null,
    label: () => t('structure.menu.revertCell'),
    run: (scope) => {
      if (scope.unstageCell) edit.unstageIndexField(scope.unstageCell.rowId, scope.unstageCell.field)
    },
  },
  {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (scope) => scope.unstageCellBatch !== null,
    label: (scope) => t('structure.menu.revertCells', { count: scope.unstageCellBatch?.length ?? 0 }),
    run: (scope) => {
      for (const cell of scope.unstageCellBatch ?? []) edit.unstageIndexField(cell.rowId, cell.field)
    },
  },
  {
    verb: 'structure.menu.removeIndexes',
    icon: Trash2,
    visible: (scope) => scope.removeBatchIds !== null,
    label: (scope) => t('structure.menu.removeIndexes', { count: scope.removeBatchIds?.length ?? 0 }),
    run: (scope) => {
      for (const id of scope.removeBatchIds ?? []) edit.stageIndexDelete(id)
    },
  },
  {
    verb: 'structure.menu.restoreIndexes',
    icon: Undo2,
    visible: (scope) => scope.restoreBatchIds !== null,
    label: (scope) => t('structure.menu.restoreIndexes', { count: scope.restoreBatchIds?.length ?? 0 }),
    run: (scope) => {
      for (const id of scope.restoreBatchIds ?? []) edit.unstageIndexDelete(id)
    },
  },
  {
    verb: 'structure.menu.addIndex',
    icon: Plus,
    label: () => t('structure.menu.addIndex'),
    run: () => {
      if (!editLocked.value) edit.addIndex()
    },
  },
  {
    verb: 'structure.menu.insertIndex',
    icon: CornerDownRight,
    visible: (scope) => !scope.rowDeleted,
    label: () => t('structure.menu.insertIndex'),
    run: (scope) => {
      if (!editLocked.value) edit.insertIndexBefore(scope.rowId)
    },
  },
  {
    verb: 'structure.menu.removeIndex',
    icon: Trash2,
    visible: (scope) => !scope.rowDeleted,
    label: () => t('structure.menu.removeIndex'),
    run: (scope) => edit.stageIndexDelete(scope.rowId),
  },
  {
    verb: 'structure.undeleteIndex',
    icon: Undo2,
    visible: (scope) => scope.rowDeleted,
    label: () => t('structure.undeleteIndex'),
    run: (scope) => edit.unstageIndexDelete(scope.rowId),
  },
]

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
    <DraftCellMenu :items="fieldsMenuItems" :scope="menu" @close="menu = null" />

    <!-- the index grid's cell verbs: the fields menu's shared vocabulary
         (clipboard, revert, add/insert/remove/restore) at index words -->
    <DraftCellMenu :items="indexMenuItems" :scope="indexMenu" @close="indexMenu = null" />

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
