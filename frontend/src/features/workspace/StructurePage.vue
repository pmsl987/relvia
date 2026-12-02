<script setup lang="ts">
/**
 * A table's structure tab: the column-level structure editor's host.
 * The fields facet is the working grid (the draft staged from the live
 * columns — edits land in the buffer, the changed cells carry the
 * unsaved mark), the right panel stages the selected row's rare
 * attributes (same buffer), and the preview band renders the server's
 * plan for the draft. Commit applies the reviewed statements; while it
 * runs the apply verb holds its loading state beside the stop verb — a
 * stop leaves what executed in effect.
 */
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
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
  Trash2,
  Undo2,
} from 'lucide-vue-next'
import Grid from '@/components/grid/Grid.vue'
import { identityRowAt, type IdentityRowRef } from '@/components/grid/draft/refs'
import { useGridActions, useGridInstance } from '@/components/grid/controller'
import DraftCellMenu from '@/components/grid/draft/DraftCellMenu.vue'
import { useDraftMenu, type MenuIO, type MenuItem, type MenuScope } from '@/components/grid/draft/menu'
import {
  useDraftRowDelete,
  type ClearPayload,
  type FillPayload,
  type RowDeletePayload,
  type SelectionIO,
} from '@/components/grid/draft/verbs'
import IndexPartsOverlay from './IndexPartsOverlay.vue'
import ForeignKeyPartsOverlay from './ForeignKeyPartsOverlay.vue'
import StructureAttributeForm from './StructureAttributeForm.vue'
import { ROW_HEIGHT } from '@/components/grid/columnSizing'
import { cellSet, cellSetAdd, type CellSet } from '@/components/grid/cellSelection'
import { seatMoves, seatTargetAt } from '@/components/grid/rowMotion'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import StructurePlanPanel from './StructurePlanPanel.vue'
import { structurePlanPanelOpen } from './structurePlanPanel'
import UiToast from '@/components/ui/UiToast.vue'
import UiVerbBar from '@/components/ui/UiVerbBar.vue'
import UiReadoutBar from '@/components/ui/UiReadoutBar.vue'
import type { ReadoutEntry } from '@/components/ui/readoutBar'
import { useUndoKeys, type EditSessionContract } from '@/components/ui/verbBar'
import { rpcErrorMessage, structurePlanErrorMessage } from '@/lib/errors'
import { delayedTrue } from '@/lib/delayedTrue'
import { copyText } from '@/lib/clipboard'
import {
  INDEX_COLUMN_SPEC,
  INDEX_FIELD_COLUMNS,
  INDEX_SELECTION_CLEAR_TEXT,
  INDEX_TEXT_COLUMNS,
  indexRowValues,
} from '@/lib/indexGridColumns'
import {
  FOREIGN_KEY_COLUMN_SPEC,
  FOREIGN_KEY_FIELD_COLUMNS,
  FOREIGN_KEY_SELECTION_CLEAR_TEXT,
  FOREIGN_KEY_TEXT_COLUMNS,
} from '@/lib/foreignKeyGridColumns'
import { MYSQL_TYPE_OPTIONS, joinTypeText, splitTypeText, typeValueText } from '@/lib/mysqlTypes'
import { defaultCellText, defaultFromCellText } from '@/lib/mysqlDefaults'
import { unsignedInHead, withUnsignedInHead } from '@/lib/mysqlTypes'
import type { ForeignKeyMeta } from '@/api/metadata'
import type { CellEditorFn } from '@/components/grid/interaction/cellEditor'
import type { GridColumn } from '@/components/grid/contract'
import { RpcError } from '@/api/rpc'
import type { StructureApplyResult } from '@/api/structure'
import type { StructureField } from '@/lib/structureDiff'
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
  structurePlanPanelOpen.value = false
  if (edit.applying.value) void edit.cancelApply()
  endGripDrag?.()
})
onDeactivated(() => endGripDrag?.())

// --- sections: the sub-tab strip over the editor's facets -----------

const sections = ['fields', 'indexes', 'foreignKeys', 'checks', 'triggers', 'options'] as const
type Section = (typeof sections)[number]

const activeSection = ref<Section>('fields')

// --- the fields facet: the draft as an editable grid ------------------

/** Server-vocabulary attributes (the structure domain's words, not
 *  translated — same convention as the inspector's raw values). Type
 *  reads as two columns — the family and its parameters (Value); the
 *  unsigned modifier lives in the right panel's form. Key rides after
 *  Default, Indexes after Key — the key toggle and the index marks
 *  are different concepts and keep different columns. */
const structureColumns: GridColumn[] = [
  { name: 'Field', type: 'text' },
  { name: 'Type', type: 'text' },
  { name: 'Value', type: 'text' },
  { name: 'Null', type: 'text' },
  { name: 'Default', type: 'text' },
  { name: 'Key', type: 'text' },
  { name: 'Indexes', type: 'text' },
  { name: 'Comment', type: 'text' },
]

/** The columns each editable field paints — the type field owns two
 *  (the Key column paints the primary field's toggle; the Indexes
 *  column paints the UNI/MUL marks read-only). Position has no cell —
 *  its seat mark lives on the drag grip, the verb's own home. */
const fieldColumns: Partial<Record<StructureField, readonly number[]>> = {
  name: [0],
  type: [1, 2],
  nullable: [3],
  default: [4],
  primary: [5],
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
  Null: t('structure.fields.notNull'),
  Default: t('structure.fields.default'),
  Key: t('structure.fields.key'),
  Indexes: t('structure.fields.indexes'),
  Comment: t('structure.fields.comment'),
}))

/** The per-cell in-cell editors (both grids share one mapping):
 *  the Type column suggests the dialect's families, the Default
 *  column its state words and the row's type family's common
 *  defaults — free text stays; the Null column toggles directly on
 *  its always-on checkbox. */
const structureCellEditor: CellEditorFn = (column, row) => {
  if (column.name === 'Type') return { kind: 'combobox', options: MYSQL_TYPE_OPTIONS }
  if (column.name === 'Null') {
    // A primary member's Null cell paints the plan's own fold (NOT
    // NULL whatever the draft flag says) — a display, not a verb; the
    // Key cell's value carries the membership boolean.
    return { kind: 'checkbox', disabled: row?.[5] === true }
  }
  // The Key cell is the membership toggle on every row — the index
  // marks live in their own column now.
  if (column.name === 'Key') return { kind: 'checkbox' }
  // The Default cell edits as plain text: a typed text is the literal,
  // an empty commit clears the default, the null and empty-string
  // states stage from the cell menu.
  return null
}

/** The key marks' icons: the Key column's toggle paint (checked/ghost)
 *  and the Indexes column's live projections (UNI/MUL), one glyph
 *  each — primary in the PK warning color — the word under the title. */
const KEY_MARK_ICONS: Record<string, { icon: Component; class: string }> = {
  PRI: { icon: Key, class: 'text-warning-text' },
  UNI: { icon: Fingerprint, class: 'text-foreground' },
  MUL: { icon: Layers, class: 'text-muted-foreground' },
}

/** The primary toggle's unchecked paint: the cell reads empty. The
 *  entry stays (a null would fall back to a bare checkbox control);
 *  invisibility keeps the icon branch and its whole-cell click. */
const KEY_TOGGLE_OFF_ICON = { icon: Key, class: 'invisible' }

function structureCellIcon(column: GridColumn, value: unknown) {
  if (column.name === 'Key') {
    // The toggle's own paint: the key glyph checked, a ghost unchecked —
    // an empty cell would hide the affordance.
    return typeof value === 'boolean'
      ? value
        ? KEY_MARK_ICONS.PRI
        : KEY_TOGGLE_OFF_ICON
      : null
  }
  if (column.name === 'Indexes') return KEY_MARK_ICONS[String(value ?? '')] ?? null
  return null
}

function rowOf(row: typeof edit.draft.value[number]): unknown[] {
  const type = splitTypeText(row.type)
  // The Indexes column paints the live mark minus the PRI word (the
  // key column owns it) — a live-row projection, new rows read empty.
  const mark = row.origin ? (edit.keyMarkByRow.value.get(row.id) ?? '') : ''
  return [
    row.name,
    withUnsignedInHead(type.head, false),
    typeValueText(row.type),
    // The Null column paints the rendered nullability — checked = the
    // constraint on; a primary member renders NOT NULL whatever its
    // draft flag says (the plan's own fold).
    !(row.nullable && !row.primary),
    // The Default cell paints the state's SQL face: the NULL marker
    // for no default, the two-quote literal for the empty string,
    // anything else as itself — no state shares another's face.
    defaultCellText(row.default),
    row.primary,
    mark === 'PRI' ? '' : mark,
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
 *  display: the family word (Type), the parameters (Value) — the
 *  unsigned modifier has no cell of its own (the right panel's
 *  checkbox), so it marks the family word. */
function addTypeMarks(changed: CellSet, row: number, row2: typeof edit.draft.value[number]): void {
  const live = edit.original.value.find((column) => column.name === row2.origin)
  if (!live) return
  const liveParts = splitTypeText(live.type)
  const rowParts = splitTypeText(row2.type)
  if (withUnsignedInHead(rowParts.head, false) !== withUnsignedInHead(liveParts.head, false)) {
    cellSetAdd(changed, row, 1)
  }
  if (typeValueText(row2.type) !== typeValueText(live.type)) {
    cellSetAdd(changed, row, 2)
  }
  if (unsignedInHead(rowParts.head) !== unsignedInHead(liveParts.head)) {
    cellSetAdd(changed, row, 1)
  }
}

/** The unsaved mark on edited cells (rows mapped to the grid's
 *  data-column indexes, the grid's contract); a new row marks all
 *  five fields. A seat move carries no tint — the grip's own standing
 *  mark is its one language. Mid-drag the set is empty: the live
 *  reordering's intermediate states are not intent, marks appear
 *  where the row lands. */
const changedCells = computed((): CellSet => {
  if (dragRowId.value !== null) return cellSet()
  const changed = cellSet()
  edit.draft.value.forEach((row, rowIndex) => {
    const fields = row.origin === null
      ? ['name', 'type', 'nullable', 'default', 'comment'] as StructureField[]
      : [...(edit.changedFieldsByRow.value.get(row.id) ?? [])]
    for (const field of fields) {
      if (field === 'type' && row.origin !== null) {
        addTypeMarks(changed, rowIndex, row)
        continue
      }
      for (const column of fieldColumns[field] ?? []) cellSetAdd(changed, rowIndex, column)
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
  Null: 70,
  Key: 44,
  Indexes: 44,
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
    if (field) edit.stageField(row.id, field, text) // Key: read-only or checkbox
  }
}

function onGridEdit(payload: { row: number; column: string; text: string }): void {
  if (editLocked.value) return
  const row = edit.draft.value[payload.row]
  if (row) edit.selectedRowId.value = row.id
  stageText(payload.row, payload.column, payload.text)
}

/** A direct toggle from a checkbox column — Null flips the
 *  constraint (the only column that emits this; the editor mapping
 *  says so). */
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
    edit.stageField(row.id, 'primary', !row.primary)
  }
}

const fieldsRowRef = (rowIndex: number) => identityRowAt(edit.draft.value, rowIndex)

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
  if (!fieldsStageGate.value) return
  runFieldsRowDelete(payload)
}

/** The fields grid's bundle: the walks stage into the draft buffer;
 *  the structured paste clamps to the draft's rows and the grid's
 *  columns, the read-only Key column consuming its field without
 *  staging so a whole-row copy keeps its column alignment. */
const fieldsActions = useGridActions<IdentityRowRef<number>>(
  () => gridEl.value,
  () => ({
    walk: fieldsWalkIO,
    clearAt: (column) => SELECTION_CLEAR_TEXT[column] ?? null,
    paste: {
      columnCount: structureColumns.length,
      resolveRow: fieldsRowRef,
      textFieldAt: (slot) => {
        const column = structureColumns[slot]?.name
        return column !== undefined && columnToField[column] !== undefined ? column : null
      },
      stage: (_row, rowIndex, field, text) => stageText(rowIndex, field, text),
    },
  }),
)

/** Structured paste — the data grid's contract: text carrying tabs or
 *  newlines fills cell by cell from the focused cell (top-left when
 *  nothing holds focus), clamped to the draft's rows and the grid's
 *  columns; a plain single value stays with the input's native paste.
 *  The read-only Key column consumes its field without staging, so a
 *  whole-row copy from a tabular source keeps its column alignment. */
function onGridPaste(event: ClipboardEvent): void {
  if (!fieldsStageGate.value) return
  edit.runGesture('draft', () => fieldsActions.onPaste(event))
}

/** A spanning selection's batch verbs. Fill writes the typed text
 *  wherever the column has a field — the structured paste's mapping
 *  (Key carries none). Delete clears the columns whose empty value is
 *  a valid edit state (the Default folds to its no-clause state);
 *  Field and Type have no empty edit state (an empty name the plan
 *  refuses, an empty type carries the live one), and Null and Key are
 *  toggles and marks. */
const SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = {
  Value: '',
  Default: '',
  Comment: '',
}

const fieldsWalkIO: SelectionIO<IdentityRowRef<number>> = {
  resolveRow: fieldsRowRef,
  fieldAt: (column) => column,
  stage: (_row, rowIndex, field, text) => stageText(rowIndex, field, text),
}

function onGridSelectionFill(payload: FillPayload): void {
  if (!fieldsStageGate.value) return
  edit.runGesture('draft', () => fieldsActions.onSelectionFill(payload))
}

function onGridSelectionClear(payload: ClearPayload): void {
  if (!fieldsStageGate.value) return
  edit.runGesture('draft', () => fieldsActions.onSelectionClear(payload))
}

// --- the bottom-dock mirror: the text-semantic cells project into
// the preview panel (the data tab's contract); the Type column
// mirrors read-only (its combobox and the stash compose have no
// dock-side spelling), Null and Key carry no text. ---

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

// --- the staged plan and its dock mirror -----------------------------

/** The whole plan as one runnable script — the dock's plan-view
 *  document and the copy-all payload, same text. */
const previewSql = computed(() =>
  (edit.plan.value?.statements ?? []).map((statement) => statement.sql).join('\n'),
)

// --- the row-verbs strip: a narrow column floating over the grid's
// left edge (the insert editor's vocabulary — the eye lands there),
// following the grid's vertical scroll. ---

const gridEl = ref<InstanceType<typeof Grid> | null>(null)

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
  edit.beginGesture('draft') // the whole drag lands as one action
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
    edit.endGesture('draft') // the drag's one action lands here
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
  locked: () => surfaceLocked.value,
  rowAt: (rowIndex) => {
    const row = edit.draft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  revert: {
    fieldOf: (column) => columnToField[column] ?? null,
    stagedFieldsOf: (rowId) => edit.changedFieldsByRow.value.get(rowId) ?? new Set(),
  },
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
      copyText(scope.text)
    },
  },
  {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    visible: () => fieldsStageGate.value,
    label: () => t('structure.menu.paste'),
    run: (scope) => {
      void menuPasteIntoCell(scope)
    },
  },
  {
    verb: 'cellMenu.setNull',
    icon: CircleOff,
    visible: (scope) =>
      fieldsStageGate.value && scope.column === 'Default' && defaultCellWritable(scope) && !scope.rowDeleted,
    label: () => t('cellMenu.setNull'),
    run: (scope) => menuStageDefault(scope.rowIndex, null),
  },
  {
    verb: 'cellMenu.setEmptyString',
    icon: Quote,
    visible: (scope) => fieldsStageGate.value && scope.column === 'Default' && !scope.rowDeleted,
    label: () => t('cellMenu.setEmptyString'),
    run: (scope) => menuStageDefault(scope.rowIndex, ''),
  },
  {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (scope) => fieldsStageGate.value && scope.unstageCell !== null,
    label: () => t('structure.menu.revertCell'),
    run: (scope) => {
      if (scope.unstageCell) edit.unstageField(scope.unstageCell.rowId, scope.unstageCell.field)
    },
  },
  {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (scope) => fieldsStageGate.value && scope.unstageCellBatch !== null,
    label: (scope) => t('structure.menu.revertCells', { count: scope.unstageCellBatch?.length ?? 0 }),
    run: (scope) => {
      edit.runGesture('draft', () => {
        for (const cell of scope.unstageCellBatch ?? []) edit.unstageField(cell.rowId, cell.field)
      })
    },
  },
  {
    verb: 'structure.menu.addField',
    icon: Plus,
    visible: () => fieldsStageGate.value,
    label: () => t('structure.menu.addField'),
    run: () => edit.addColumn(),
  },
  {
    verb: 'structure.menu.insertField',
    icon: CornerDownRight,
    visible: (scope) => fieldsStageGate.value && !scope.rowDeleted,
    label: () => t('structure.menu.insertField'),
    run: (scope) => edit.insertColumnBefore(scope.rowId),
  },
  {
    verb: 'structure.menu.removeField',
    icon: Trash2,
    visible: (scope) => fieldsStageGate.value && !scope.rowDeleted,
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
    verb: 'structure.undeleteField',
    icon: Undo2,
    visible: (scope) => fieldsStageGate.value && scope.rowDeleted,
    label: () => t('structure.undeleteField'),
    run: (scope) => edit.unstageDelete(scope.rowId),
  },
  {
    verb: 'structure.menu.restoreFields',
    icon: Undo2,
    visible: (scope) => fieldsStageGate.value && scope.restoreBatchIds !== null,
    label: (scope) => t('structure.menu.restoreFields', { count: scope.restoreBatchIds?.length ?? 0 }),
    run: (scope) => {
      if (scope.restoreBatchIds) edit.unstageDeletes(scope.restoreBatchIds)
    },
  },
  {
    verb: 'structure.menu.moveUp',
    icon: ArrowUp,
    visible: () => fieldsStageGate.value,
    label: () => t('structure.menu.moveUp'),
    disabled: (scope) => !(scope.rowIndex > 0 && !scope.rowDeleted),
    run: (scope) => withSeatSlide(() => edit.moveRow(scope.rowId, -1)),
  },
  {
    verb: 'structure.menu.moveDown',
    icon: ArrowDown,
    visible: () => fieldsStageGate.value,
    label: () => t('structure.menu.moveDown'),
    disabled: (scope) => !(scope.rowIndex < edit.draft.value.length - 1 && !scope.rowDeleted),
    run: (scope) => withSeatSlide(() => edit.moveRow(scope.rowId, 1)),
  },
]

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view (the data tab's add verb's same
 *  reveal — the bar sits fixed, the row may land below the fold). */
function onAddColumn(): void {
  if (!editLocked.value) {
    const row = edit.addColumn()
    void nextTick(() => {
      const index = edit.draft.value.findIndex((candidate) => candidate.id === row.id)
      if (index >= 0) gridEl.value?.revealRow(index)
    })
  }
}

/** The rows the fields grid holds selected — the remove verb's
 *  targets; an empty selection falls back to the focused row (the
 *  data tab's verb bar's same mind). */
const selectedFieldRows = computed(() => {
  const grid = gridEl.value
  if (!grid) return []
  const rows = grid.selectedRows ?? []
  if (rows.length === 0 && grid.focusedCell) return [grid.focusedCell.row]
  return [...rows]
})

const hasSelectedFieldRows = computed(() => selectedFieldRows.value.length > 0)

function onDeleteSelectedFieldRows(): void {
  const ids = selectedFieldRows.value
    .map((rowIndex) => edit.draft.value[rowIndex]?.id)
    .filter((id): id is number => id !== undefined)
  edit.stageDeletes(ids)
}

const planErrorMessage = computed(() =>
  edit.planError.value ? structurePlanErrorMessage(edit.planError.value) : '',
)

// --- apply: the standing preview is the review; submit runs it -----

/** The last apply run's outcome — the readout footer's resident line:
 *  a clean run reads the applied count, failure and stop read their
 *  own words; before the first run the line reads the not-yet word. */
const applyOutcome = ref<{ text: string; failed: boolean }>({ text: '', failed: false })
// The toast's own visibility: closing it hides the announcement, the
// footer line keeps the outcome until the next attempt replaces it.
const applyToast = ref(false)

// Readout footer: one resident line, the last run's outcome — empty
// until the first run (the plan band above reviews ahead, this line
// keeps the run's result).
const readoutEntries = computed<ReadoutEntry[]>(() => [
  {
    text: applyOutcome.value.text,
    tone: applyOutcome.value.failed ? 'error' : undefined,
  },
])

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
 *  clean run reloads silently (the footer keeps the applied count); a
 *  failed or stopped one announces through the toast — the reload
 *  then shows what actually landed. */
async function applyDraft(): Promise<void> {
  const plan = edit.plan.value
  if (!plan || edit.planning.value || edit.applying.value) return
  applyOutcome.value = { text: '', failed: false } // a stale outcome never outlives the retry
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
  if (reason === '' && !failed) {
    applyOutcome.value = {
      text: t('structure.applied'),
      failed: false,
    }
    return
  }
  const detail = String(
    failed?.error?.params?.reason ?? failed?.error?.detail ?? failed?.error?.code ?? '',
  )
  applyOutcome.value = {
    text: cancelled
      ? t('structure.applyCancelled')
      : reason !== ''
        ? reason
        : detail,
    failed: !cancelled,
  }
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

// --- the edit verb bar's contract: the facet-routed undo stack; the
//     page's locks fold into the gates ---
const fieldsContract: EditSessionContract = {
  pending: edit.dirtyCount,
  applying: edit.applying,
  canApply: computed(
    () =>
      !surfaceLocked.value &&
      edit.dirtyCount.value > 0 &&
      edit.plan.value !== null &&
      !edit.planning.value &&
      !edit.applying.value,
  ),
  canDiscard: computed(() => !surfaceLocked.value && edit.dirtyCount.value > 0),
  canUndo: computed(() => !editLocked.value && edit.canUndoFields.value),
  canRedo: computed(() => !editLocked.value && edit.canRedoFields.value),
  apply: applyDraft,
  discard: () => edit.resetAll(),
  stop: () => {
    void edit.cancelApply()
  },
  undo: () => edit.undoFields(),
  redo: () => edit.redoFields(),
}

const indexesContract: EditSessionContract = {
  ...fieldsContract,
  canUndo: computed(() => !editLocked.value && edit.canUndoIndexes.value),
  canRedo: computed(() => !editLocked.value && edit.canRedoIndexes.value),
  undo: () => edit.undoIndexes(),
  redo: () => edit.redoIndexes(),
}

const foreignKeysContract: EditSessionContract = {
  ...fieldsContract,
  canUndo: computed(() => !editLocked.value && edit.canUndoForeignKeys.value),
  canRedo: computed(() => !editLocked.value && edit.canRedoForeignKeys.value),
  undo: () => edit.undoForeignKeys(),
  redo: () => edit.redoForeignKeys(),
}

const editContract = computed(() =>
  activeSection.value === 'fields'
    ? fieldsContract
    : activeSection.value === 'indexes'
      ? indexesContract
      : foreignKeysContract,
)
const onStackedFacet = computed(
  () =>
    activeSection.value === 'fields' ||
    activeSection.value === 'indexes' ||
    activeSection.value === 'foreignKeys',
)

useUndoKeys(
  () => (onStackedFacet.value ? editContract.value : null),
  () => props.tab.id === workspace.activeTabId,
)

/** The fields grid's machine instance: assembled here; the seven
 *  machine events are the callbacks below. The props literal is built
 *  whole on every machine read and the machine reads at assembly (its
 *  watch sources evaluate immediately) — the block sits below every
 *  const the literal names. */
const fieldsGrid = useGridInstance({
  engine: () => gridEl.value,
  props: () => ({
    rows: structureRows.value,
    columns: structureColumns,
    editable: !surfaceLocked.value,
    movedRows: movedRows.value,
    deletedRows: deletedRows.value,
    dataEpoch: edit.structureEpoch.value,
  }),
  busy: () => edit.applying.value,
  events: {
    cellEdit: onGridEdit,
    cellFocus: onGridFocus,
    cellMenu: (payload) => onGridMenu(payload),
    rowDelete: onGridRowDelete,
    selectionFill: onGridSelectionFill,
    selectionClear: onGridSelectionClear,
    cellActivate: ({ row, column }) => {
      const col = structureColumns[column]
      if (col) onGridToggle({ row, column: col.name })
    },
  },
})

/** The staging verbs' shared gate — the instance's folded editable
 *  projection (a locked surface or a running apply drops them). */
const fieldsStageGate = computed(() => fieldsGrid.view.editable)

/** The selected row's live column — the attribute form's untouched
 *  baseline (fallback values and staged marks read it). */
function liveColumnOf(row: { origin: string | null }): {
  type?: string
  charset?: string
  collation?: string
  extra?: string
} | null {
  if (row.origin === null) return null
  return edit.original.value.find((column) => column.name === row.origin) ?? null
}

/** The attribute form's stage: the same buffer every grid edit takes —
 *  the plan channel's watch picks it up with the rest. The unsigned
 *  flag is not a draft field of its own: it flips the type head's
 *  modifier (the head carries its parameters through, no mainstream
 *  refill). */
function onAttributeStage(
  field: 'auto_increment' | 'invisible' | 'on_update' | 'charset' | 'unsigned',
  value: string,
): void {
  if (editLocked.value) return
  const row = edit.selectedRow.value
  if (!row) return
  if (field === 'unsigned') {
    const parts = splitTypeText(row.type)
    const head = withUnsignedInHead(parts.head, value === 'on')
    edit.stageField(row.id, 'type', joinTypeText(head, parts.params))
    return
  }
  edit.stageField(row.id, field, value)
}

// --- the indexes facet: the secondary indexes as an editable grid -----
// The grid's columns, slot maps, and the text verbs' mappings derive
// from the spec in lib/indexGridColumns — one entry per column.

const indexColumns: GridColumn[] = INDEX_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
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

/** The index staging verbs' shared gate — the fields facet's gate at
 *  index vocabulary. */
const indexStageGate = computed(() => indexGrid.view.editable)

/** Header labels — the structure.fields vocabulary's index siblings. */
const indexHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.indexes.name'),
  Kind: t('structure.indexes.kind'),
  Unique: t('structure.indexes.unique'),
  Columns: t('structure.indexes.columns'),
  Comment: t('structure.fields.comment'),
}))

/** Header labels — the foreign keys grid's own vocabulary. */
const fkHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.foreignKeys.name'),
  Columns: t('structure.foreignKeys.columns'),
  Reference: t('structure.foreignKeys.reference'),
  'On Update': t('structure.foreignKeys.onUpdate'),
  'On Delete': t('structure.foreignKeys.onDelete'),
}))

/** Local map, not persisted — the section's remount keeps the user's
 *  dragged widths (the index grid's same wiring). */
const fkWidthOverrides = ref<Record<string, number>>({})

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

const indexChangedCells = computed((): CellSet => {
  const changed = cellSet()
  edit.indexDraft.value.forEach((row, rowIndex) => {
    const change = edit.indexChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.index.id === row.id) ||
        ((candidate.kind === 'redefine' || candidate.kind === 'rename') &&
          candidate.index.id === row.id),
    )
    if (change && change.kind === 'add') {
      for (let column = 0; column < indexColumns.length; column++) cellSetAdd(changed, rowIndex, column)
      return
    }
    if (change && change.kind === 'rename') {
      cellSetAdd(changed, rowIndex, 0) // the rename's own cell
      return
    }
    if (change && change.kind === 'redefine') {
      for (const field of change.fields) {
        const column = INDEX_FIELD_COLUMNS[field]
        if (column !== undefined) cellSetAdd(changed, rowIndex, column)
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

const indexRowRef = (rowIndex: number) => identityRowAt(edit.indexDraft.value, rowIndex)

const runIndexRowDelete = useDraftRowDelete(() => ({
  rowIdAt: (rowIndex) => indexRowRef(rowIndex)?.rowId ?? null,
  deleteOne: (id) => edit.stageIndexDelete(id),
  restoreOne: (id) => edit.unstageIndexDelete(id),
  deletedOf: (id) => edit.indexDraft.value.find((row) => row.id === id)?.deleted === true,
  deleteMany: (ids) => edit.stageIndexDeletes(ids),
}))

function onIndexRowDelete(payload: RowDeletePayload): void {
  if (edit.applying.value) return
  runIndexRowDelete(payload)
}

/** The spanning-selection's text verbs mirror the fields facet's; the
 *  column mappings and their clear semantics derive from the grid's
 *  column spec (lib/indexGridColumns). Addressed by row id — a paste
 *  that grew the draft stages the row it grew, not the walked index. */
function stageIndexCell(rowId: number, column: string, text: string): void {
  const field = INDEX_TEXT_COLUMNS[column]
  const row = edit.indexDraft.value.find((candidate) => candidate.id === rowId)
  if (!field || !row || row.deleted) return
  edit.stageIndexField(row.id, field, text)
}

const indexWalkIO: SelectionIO<IdentityRowRef<number>> = {
  resolveRow: indexRowRef,
  fieldAt: (column) => (INDEX_TEXT_COLUMNS[column] !== undefined ? column : null),
  stage: (row, _rowIndex, field, text) => stageIndexCell(row.rowId, field, text),
}

/** The index grid's machine instance. */
const indexGrid = useGridInstance({
  engine: () => indexGridEl.value,
  props: () => ({
    rows: indexRows.value,
    columns: indexColumns,
    editable: !surfaceLocked.value,
    deletedRows: indexDeletedRows.value,
    dataEpoch: edit.structureEpoch.value,
  }),
  busy: () => edit.applying.value,
  events: {
    cellEdit: onIndexEdit,
    cellMenu: (payload) => onIndexMenu(payload),
    rowDelete: onIndexRowDelete,
    selectionFill: onIndexSelectionFill,
    selectionClear: onIndexSelectionClear,
    cellActivate: ({ row, column }) => {
      const col = indexColumns[column]
      if (col) onIndexToggle({ row, column: col.name })
    },
  },
})

/** The index grid's bundle: the walks stage by row id (a paste that
 *  grew the draft stages the row it grew, not the walked index); the
 *  paste extends — lines past the draft's end create a new index each,
 *  appended in order. */
const indexActions = useGridActions<IdentityRowRef<number>>(
  () => indexGridEl.value,
  () => ({
    walk: indexWalkIO,
    clearAt: (column) => INDEX_SELECTION_CLEAR_TEXT[column] ?? null,
    paste: {
      columnCount: indexColumns.length,
      resolveRow: (index) => {
        const existing = edit.indexDraft.value[index]
        if (existing) return { kind: 'identity', rowId: existing.id }
        const grown = edit.addIndex()
        return { kind: 'identity', rowId: grown.id }
      },
      textFieldAt: (slot) => {
        const column = indexColumns[slot]?.name
        return column !== undefined && INDEX_TEXT_COLUMNS[column] !== undefined ? column : null
      },
      stage: (row, _rowIndex, field, text) => stageIndexCell(row.rowId, field, text),
    },
  }),
)

function onIndexSelectionFill(payload: FillPayload): void {
  if (!indexStageGate.value) return
  edit.runGesture('index', () => indexActions.onSelectionFill(payload))
}

function onIndexSelectionClear(payload: ClearPayload): void {
  if (!indexStageGate.value) return
  edit.runGesture('index', () => indexActions.onSelectionClear(payload))
}

function onIndexPaste(event: ClipboardEvent): void {
  if (!indexStageGate.value) return
  edit.runGesture('index', () => indexActions.onPaste(event))
}

// --- the index facet's row verbs: the verb bar's add/remove at index
// vocabulary; staged deletes restore (the cell menu, the undo). ---

const indexGridEl = ref<InstanceType<typeof Grid> | null>(null)

function onAddIndex(): void {
  if (!editLocked.value) {
    const row = edit.addIndex()
    void nextTick(() => {
      const index = edit.indexDraft.value.findIndex((candidate) => candidate.id === row.id)
      if (index >= 0) indexGridEl.value?.revealRow(index)
    })
  }
}

/** The index grid's selected rows — the remove verb's targets; the
 *  fields grid's same fallback (empty selection reads the focused
 *  row). */
const selectedIndexRows = computed(() => {
  const grid = indexGridEl.value
  if (!grid) return []
  const rows = grid.selectedRows ?? []
  if (rows.length === 0 && grid.focusedCell) return [grid.focusedCell.row]
  return [...rows]
})

const hasSelectedIndexRows = computed(() => selectedIndexRows.value.length > 0)

function onDeleteSelectedIndexRows(): void {
  const ids = selectedIndexRows.value
    .map((rowIndex) => edit.indexDraft.value[rowIndex]?.id)
    .filter((id): id is number => id !== undefined)
  edit.stageIndexDeletes(ids)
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
  locked: () => surfaceLocked.value,
  rowAt: (rowIndex) => {
    const row = edit.indexDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  revert: {
    fieldOf: (column) => INDEX_TEXT_COLUMNS[column] ?? null,
    stagedFieldsOf: stagedIndexFields,
  },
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
      copyText(scope.text)
    },
  },
  {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    visible: () => indexStageGate.value,
    label: () => t('structure.menu.paste'),
    run: (scope) => {
      void indexPasteIntoCell(scope)
    },
  },
  {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (scope) => indexStageGate.value && scope.unstageCell !== null,
    label: () => t('structure.menu.revertCell'),
    run: (scope) => {
      if (scope.unstageCell) edit.unstageIndexField(scope.unstageCell.rowId, scope.unstageCell.field)
    },
  },
  {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (scope) => indexStageGate.value && scope.unstageCellBatch !== null,
    label: (scope) => t('structure.menu.revertCells', { count: scope.unstageCellBatch?.length ?? 0 }),
    run: (scope) => {
      edit.runGesture('index', () => {
        for (const cell of scope.unstageCellBatch ?? []) edit.unstageIndexField(cell.rowId, cell.field)
      })
    },
  },
  {
    verb: 'structure.menu.removeIndexes',
    icon: Trash2,
    visible: (scope) => indexStageGate.value && scope.removeBatchIds !== null,
    label: (scope) => t('structure.menu.removeIndexes', { count: scope.removeBatchIds?.length ?? 0 }),
    run: (scope) => {
      edit.stageIndexDeletes(scope.removeBatchIds ?? [])
    },
  },
  {
    verb: 'structure.menu.restoreIndexes',
    icon: Undo2,
    visible: (scope) => indexStageGate.value && scope.restoreBatchIds !== null,
    label: (scope) => t('structure.menu.restoreIndexes', { count: scope.restoreBatchIds?.length ?? 0 }),
    run: (scope) => {
      edit.unstageIndexDeletes(scope.restoreBatchIds ?? [])
    },
  },
  {
    verb: 'structure.menu.addIndex',
    icon: Plus,
    visible: () => indexStageGate.value,
    label: () => t('structure.menu.addIndex'),
    run: () => edit.addIndex(),
  },
  {
    verb: 'structure.menu.insertIndex',
    icon: CornerDownRight,
    visible: (scope) => indexStageGate.value && !scope.rowDeleted,
    label: () => t('structure.menu.insertIndex'),
    run: (scope) => edit.insertIndexBefore(scope.rowId),
  },
  {
    verb: 'structure.menu.removeIndex',
    icon: Trash2,
    visible: (scope) => indexStageGate.value && !scope.rowDeleted,
    label: () => t('structure.menu.removeIndex'),
    run: (scope) => edit.stageIndexDelete(scope.rowId),
  },
  {
    verb: 'structure.undeleteIndex',
    icon: Undo2,
    visible: (scope) => indexStageGate.value && scope.rowDeleted,
    label: () => t('structure.undeleteIndex'),
    run: (scope) => edit.unstageIndexDelete(scope.rowId),
  },
]

// --- the foreign keys section: the constraint aggregates as an
// editable grid — the index grid's verbs at foreign key vocabulary ---
// The grid's columns and mappings derive from the spec in
// lib/foreignKeyGridColumns — one entry per column.

const fkColumns: GridColumn[] = FOREIGN_KEY_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

const fkColumnToField: Record<string, string> = Object.fromEntries(
  FOREIGN_KEY_COLUMN_SPEC.map(({ name, field }) => [name, field]),
)

const FK_ACTION_OPTIONS: readonly string[] = ['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION']

function foreignKeyLiveOf(row: { origin: string | null }): ForeignKeyMeta | undefined {
  if (row.origin === null) return undefined
  return edit.originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
}

/** The staged action words render as the DDL spellings; the live side
 *  keeps the server's own word. */
const FK_ACTION_WORDS: Record<string, string> = {
  restrict: 'RESTRICT',
  cascade: 'CASCADE',
  'set null': 'SET NULL',
  'no action': 'NO ACTION',
}

function fkRowOf(row: typeof edit.fkDraft.value[number]): unknown[] {
  const live = foreignKeyLiveOf(row)
  return [
    row.name,
    row.columns.join(', '),
    row.referenceText,
    row.onUpdate !== '' ? FK_ACTION_WORDS[row.onUpdate] ?? row.onUpdate : live?.on_update ?? 'NO ACTION',
    row.onDelete !== '' ? FK_ACTION_WORDS[row.onDelete] ?? row.onDelete : live?.on_delete ?? 'NO ACTION',
  ]
}

const fkRows = computed(() => edit.fkDraft.value.map(fkRowOf))

const fkDeletedRows = computed(
  () =>
    new Set(
      edit.fkDraft.value
        .map((row, index) => (row.deleted ? index : -1))
        .filter((index) => index >= 0),
    ),
)

const fkChangedCells = computed((): CellSet => {
  const changed = cellSet()
  edit.fkDraft.value.forEach((row, rowIndex) => {
    const change = edit.fkChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.fk.id === row.id) ||
        (candidate.kind === 'redefine' && candidate.fk.id === row.id),
    )
    if (change && change.kind === 'add') {
      for (let column = 0; column < fkColumns.length; column++) cellSetAdd(changed, rowIndex, column)
      return
    }
    if (change && change.kind === 'redefine') {
      for (const field of change.fields) {
        const column = FOREIGN_KEY_FIELD_COLUMNS[field]
        if (column !== undefined) cellSetAdd(changed, rowIndex, column)
      }
    }
  })
  return changed
})

const fkCellEditor: CellEditorFn = (column) => {
  if (column.name === 'On Update' || column.name === 'On Delete') {
    return { kind: 'combobox', options: FK_ACTION_OPTIONS }
  }
  // The columns cell: a combobox over this table's columns (a single
  // pick per edit — composite keys edit through repeat picks or the
  // paste path).
  if (column.name === 'Columns') {
    return { kind: 'combobox', options: fkColumnOptions.value }
  }
  // The reference cell: a plain text editor with the popover's action
  // entry (the parts cell's decoration vocabulary).
  if (column.name === 'Reference') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.foreignKeys.reference') } }
  }
  return null
}

/** The columns cell's word list: this table's own columns. */
const fkColumnOptions = computed(() => edit.original.value.map((column) => column.name))

function onFkEdit(payload: { row: number; column: string; text: string }): void {
  if (editLocked.value) return
  const row = edit.fkDraft.value[payload.row]
  if (!row) return
  const field = fkColumnToField[payload.column]
  if (field === 'columns') {
    // The combobox pick lands one column per edit; a typed composite
    // list splits through the same split.
    const picked = splitColumnList(payload.text)
    edit.stageForeignKeyField(row.id, 'columns', picked.length > 0 ? picked : [])
    return
  }
  if (field) edit.stageForeignKeyField(row.id, field, payload.text)
}

/** The columns cell's text splits back into the draft's column list —
 *  top-level commas only; an unparsable token keeps its raw text (the
 *  plan judges). */
function splitColumnList(text: string): string[] {
  return text
    .split(',')
    .map((column) => column.trim())
    .filter((column) => column !== '')
}

const fkRowRef = (rowIndex: number) => identityRowAt(edit.fkDraft.value, rowIndex)

const runFkRowDelete = useDraftRowDelete(() => ({
  rowIdAt: (rowIndex) => fkRowRef(rowIndex)?.rowId ?? null,
  deleteOne: (id) => edit.stageForeignKeyDelete(id),
  restoreOne: (id) => edit.unstageForeignKeyDelete(id),
  deletedOf: (id) => edit.fkDraft.value.find((row) => row.id === id)?.deleted === true,
  deleteMany: (ids) => edit.stageForeignKeyDeletes(ids),
}))

function onFkRowDelete(payload: RowDeletePayload): void {
  if (edit.applying.value) return
  runFkRowDelete(payload)
}

/** The spanning-selection's text verbs mirror the index grid's. */
function stageFkCell(rowId: number, column: string, text: string): void {
  const field = FOREIGN_KEY_TEXT_COLUMNS[column]
  const row = edit.fkDraft.value.find((candidate) => candidate.id === rowId)
  if (!field || !row || row.deleted) return
  if (field === 'columns') {
    edit.stageForeignKeyField(rowId, 'columns', splitColumnList(text))
    return
  }
  edit.stageForeignKeyField(rowId, field, text)
}

const fkWalkIO: SelectionIO<IdentityRowRef<number>> = {
  resolveRow: fkRowRef,
  fieldAt: (column) => (FOREIGN_KEY_TEXT_COLUMNS[column] !== undefined ? column : null),
  stage: (row, _rowIndex, field, text) => stageFkCell(row.rowId, field, text),
}

/** The foreign keys grid's machine instance. */
const fkGrid = useGridInstance({
  engine: () => fkGridEl.value,
  props: () => ({
    rows: fkRows.value,
    columns: fkColumns,
    editable: !surfaceLocked.value,
    deletedRows: fkDeletedRows.value,
    dataEpoch: edit.structureEpoch.value,
  }),
  busy: () => edit.applying.value,
  events: {
    cellEdit: onFkEdit,
    cellMenu: (payload) => onFkMenu(payload),
    rowDelete: onFkRowDelete,
    selectionFill: onFkSelectionFill,
    selectionClear: onFkSelectionClear,
  },
})

const fkGridEl = ref<InstanceType<typeof Grid> | null>(null)

/** The foreign keys grid's bundle: the walks stage by row id; the
 *  paste extends — lines past the draft's end create a new foreign
 *  key each, appended in order. */
const fkActionsBundle = useGridActions<IdentityRowRef<number>>(
  () => fkGridEl.value,
  () => ({
    walk: fkWalkIO,
    clearAt: (column) => FOREIGN_KEY_SELECTION_CLEAR_TEXT[column] ?? null,
    paste: {
      columnCount: fkColumns.length,
      resolveRow: (index) => {
        const existing = edit.fkDraft.value[index]
        if (existing) return { kind: 'identity', rowId: existing.id }
        const grown = edit.addForeignKey()
        return { kind: 'identity', rowId: grown.id }
      },
      textFieldAt: (slot) => {
        const column = fkColumns[slot]?.name
        return column !== undefined && FOREIGN_KEY_TEXT_COLUMNS[column] !== undefined ? column : null
      },
      stage: (row, _rowIndex, field, text) => stageFkCell(row.rowId, field, text),
    },
  }),
)

function onFkSelectionFill(payload: FillPayload): void {
  if (!fkStageGate.value) return
  edit.runGesture('fk', () => fkActionsBundle.onSelectionFill(payload))
}

function onFkSelectionClear(payload: ClearPayload): void {
  if (!fkStageGate.value) return
  edit.runGesture('fk', () => fkActionsBundle.onSelectionClear(payload))
}

function onFkPaste(event: ClipboardEvent): void {
  if (!fkStageGate.value) return
  edit.runGesture('fk', () => fkActionsBundle.onPaste(event))
}

/** The foreign keys staging verbs' shared gate. */
const fkStageGate = computed(() => fkGrid.view.editable)

function onAddForeignKey(): void {
  if (!editLocked.value) {
    const row = edit.addForeignKey()
    void nextTick(() => {
      const index = edit.fkDraft.value.findIndex((candidate) => candidate.id === row.id)
      if (index >= 0) fkGridEl.value?.revealRow(index)
    })
  }
}

/** The grid's selected rows — the remove verb's targets (the fields
 *  grid's same fallback: empty selection reads the focused row). */
const selectedFkRows = computed(() => {
  const grid = fkGridEl.value
  if (!grid) return []
  const rows = grid.selectedRows ?? []
  if (rows.length === 0 && grid.focusedCell) return [grid.focusedCell.row]
  return [...rows]
})

const hasSelectedFkRows = computed(() => selectedFkRows.value.length > 0)

function onDeleteSelectedFkRows(): void {
  const ids = selectedFkRows.value
    .map((rowIndex) => edit.fkDraft.value[rowIndex]?.id)
    .filter((id): id is number => id !== undefined)
  edit.stageForeignKeyDeletes(ids)
}

// --- the cell menu: the fields menu's shared vocabulary at foreign
// key words -----------------------------------------------------------

function stagedFkFields(rowId: number): Set<string> {
  for (const change of edit.fkChanges.value) {
    if (change.kind === 'redefine' && change.fk.id === rowId) {
      return new Set(change.fields)
    }
  }
  return new Set()
}

const fkMenuIO: MenuIO = {
  locked: () => surfaceLocked.value,
  rowAt: (rowIndex) => {
    const row = edit.fkDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  revert: {
    fieldOf: (column) => FOREIGN_KEY_TEXT_COLUMNS[column] ?? null,
    stagedFieldsOf: stagedFkFields,
  },
}

const { scope: fkMenu, open: onFkMenu } = useDraftMenu(fkMenuIO)

const fkMenuItems: MenuItem[] = [
  {
    verb: 'cellMenu.copy',
    icon: Copy,
    label: () => t('cellMenu.copy'),
    run: (scope) => {
      copyText(scope.text)
    },
  },
  {
    verb: 'structure.menu.paste',
    icon: ClipboardPaste,
    visible: () => fkStageGate.value,
    label: () => t('structure.menu.paste'),
    run: (scope) => {
      const row = edit.fkDraft.value[scope.rowIndex]
      const field = fkColumnToField[scope.column]
      if (row && field) {
        void navigator.clipboard
          .readText()
          .then((text) => stageFkCell(row.id, scope.column, text))
          .catch(() => {})
      }
    },
  },
  {
    verb: 'structure.menu.revertCell',
    icon: Undo2,
    visible: (scope) => fkStageGate.value && scope.unstageCell !== null,
    label: () => t('structure.menu.revertCell'),
    run: (scope) => {
      if (scope.unstageCell) edit.unstageForeignKeyField(scope.unstageCell.rowId, scope.unstageCell.field)
    },
  },
  {
    verb: 'structure.menu.revertCells',
    icon: Undo2,
    visible: (scope) => fkStageGate.value && scope.unstageCellBatch !== null,
    label: (scope) => t('structure.menu.revertCells', { count: scope.unstageCellBatch?.length ?? 0 }),
    run: (scope) => {
      edit.runGesture('fk', () => {
        for (const cell of scope.unstageCellBatch ?? []) edit.unstageForeignKeyField(cell.rowId, cell.field)
      })
    },
  },
  {
    verb: 'structure.menu.removeForeignKeys',
    icon: Trash2,
    visible: (scope) => fkStageGate.value && scope.removeBatchIds !== null,
    label: (scope) => t('structure.menu.removeForeignKeys', { count: scope.removeBatchIds?.length ?? 0 }),
    run: (scope) => {
      edit.stageForeignKeyDeletes(scope.removeBatchIds ?? [])
    },
  },
  {
    verb: 'structure.menu.restoreForeignKeys',
    icon: Undo2,
    visible: (scope) => fkStageGate.value && scope.restoreBatchIds !== null,
    label: (scope) => t('structure.menu.restoreForeignKeys', { count: scope.restoreBatchIds?.length ?? 0 }),
    run: (scope) => {
      edit.unstageForeignKeyDeletes(scope.restoreBatchIds ?? [])
    },
  },
  {
    verb: 'structure.menu.addForeignKey',
    icon: Plus,
    visible: () => fkStageGate.value,
    label: () => t('structure.menu.addForeignKey'),
    run: () => edit.addForeignKey(),
  },
  {
    verb: 'structure.menu.insertForeignKey',
    icon: CornerDownRight,
    visible: (scope) => fkStageGate.value && !scope.rowDeleted,
    label: () => t('structure.menu.insertForeignKey'),
    run: (scope) => edit.insertForeignKeyBefore(scope.rowId),
  },
  {
    verb: 'structure.menu.removeForeignKey',
    icon: Trash2,
    visible: (scope) => fkStageGate.value && !scope.rowDeleted,
    label: () => t('structure.menu.removeForeignKey'),
    run: (scope) => edit.stageForeignKeyDelete(scope.rowId),
  },
  {
    verb: 'structure.undeleteForeignKey',
    icon: Undo2,
    visible: (scope) => fkStageGate.value && scope.rowDeleted,
    label: () => t('structure.undeleteForeignKey'),
    run: (scope) => edit.unstageForeignKeyDelete(scope.rowId),
  },
]

// --- the reference popover: summoned from the cell's action entry ----

const fkPopover = ref<{
  rowId: number
  cell: { left: number; top: number; right: number; bottom: number }
  text: string
} | null>(null)

let fkSuppressUntil = 0

function onFkAction(payload: {
  cell: { left: number; top: number; right: number; bottom: number }
  row: number
  column: string
}): void {
  if (payload.column !== 'Reference') return
  if (fkPopover.value) {
    fkPopover.value = null
    return
  }
  if (performance.now() < fkSuppressUntil) return
  const row = edit.fkDraft.value[payload.row]
  if (!row || row.deleted) return
  fkPopover.value = { rowId: row.id, cell: payload.cell, text: row.referenceText }
}

function onFkCompose(text: string): void {
  const popover = fkPopover.value
  if (popover) edit.stageForeignKeyField(popover.rowId, 'reference', text)
}

function onFkPopoverClose(): void {
  fkPopover.value = null
  fkSuppressUntil = performance.now() + 150
}

</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-card"
    :class="edit.applying.value ? 'cursor-progress' : ''"
  >
    <div class="flex min-h-0 flex-1 flex-col">
      <!-- section strip: the inspector's sub-view vocabulary (quiet
           pills, accent on the active one); a running apply pins the
           panel below inert (pointer-events off, the cursor carries
           the progress word). The row verbs and the commit verbs share
           the verb bar at the grid's foot (the data tab's), the seat
           grip lives in the grid's gutter -->
      <div
        class="flex h-7 shrink-0 items-center gap-1 border-b border-border px-2"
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
        <UiStateBlock
          v-if="activeSection === 'fields' && edit.error.value"
          :message="edit.error.value"
          tone="error"
          mono
          :action-label="t('workspace.refresh')"
          @action="void edit.load()"
        />
        <!-- The grid stays mounted across a reload (its stale draft
             keeps the seat warm — no unmount/remount flash); the slow
             load paints over it, the fast one swaps data in place. The
             selected field's rare attributes ride the right panel, the
             grid's own header line continued (same muted band, the
             selected field's name in its place); the row verbs live in
             the verb bar below, the seat grip in the grid's gutter. -->
        <div v-else-if="activeSection === 'fields'" class="flex min-h-0 flex-1">
          <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <Grid
              ref="gridEl"
              :instance="fieldsGrid"
              :columns="structureColumns"
              :rows="structureRows"
              :cell-editor="structureCellEditor"
              :cell-icon="structureCellIcon"
              :header-labels="structureHeaderLabels"
              :corner-menu="false"
              :row-numbers="false"
              :header-types="false"
              :header-comments="false"
              :changed-cells="changedCells"
              :deleted-rows="deletedRows"
              :data-epoch="edit.structureEpoch.value"
              :width-overrides="widthOverrides"
              :row-grip="t('structure.dragRow')"
              @update-width-overrides="widthOverrides = $event"
              @grip-press="onGripPress"
              @paste="onGridPaste"
            />
            <UiOverlay v-if="loadingPaint" class="text-xs text-muted-foreground">
              {{ t('workspace.loading') }}
            </UiOverlay>
          </div>
          <!-- the attributes panel: a resident shell — the empty state
               is a caption, not an absence (the grid's width never
               jumps on selection). The header line continues the grid
               header's own face: the height comes from the grid
               instance's exposed headerHeight (one source, no drift);
               the muted band, the mono semibold label, and the bottom
               rule are the header row's face in Grid.vue's template —
               a change there is a change here. -->
          <aside class="flex w-72 shrink-0 flex-col border-l border-border">
            <div
              class="flex shrink-0 items-center border-b border-border bg-muted/75 px-2"
              :style="{ height: gridEl?.headerHeight ?? '1.75rem' }"
            >
              <span class="truncate font-mono text-xs font-semibold text-foreground">
                {{ edit.selectedRow.value?.name ?? t('structure.shared.attributes') }}
              </span>
            </div>
            <div class="flex min-h-0 flex-1 flex-col overflow-auto">
              <StructureAttributeForm
                v-if="edit.selectedRow.value"
                :row="edit.selectedRow.value"
                :live="liveColumnOf(edit.selectedRow.value)"
                :disabled="editLocked"
                @stage="onAttributeStage"
              />
              <p v-else class="m-auto px-3 text-center text-3xs text-muted-foreground">
                {{ t('structure.shared.attributesEmpty') }}
              </p>
            </div>
          </aside>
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
             verb bar's add/remove, the cell menu); PRIMARY is not
             a row here (the fields face's key marks carry it) -->
        <div v-else-if="activeSection === 'indexes'" class="relative flex min-h-0 flex-1 flex-col">
          <Grid
            ref="indexGridEl"
            :instance="indexGrid"
            :columns="indexColumns"
            :rows="indexRows"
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
            @update-width-overrides="indexWidthOverrides = $event"
            @cell-action="onIndexAction"
            @paste="onIndexPaste"
          />
        </div>
        <!-- the foreign keys section: the constraint aggregates as an
             editable grid — the index grid's verbs at foreign key
             vocabulary; the reference popover summons from the cell's
             action entry -->
        <div v-else-if="activeSection === 'foreignKeys'" class="relative flex min-h-0 flex-1 flex-col">
          <Grid
            ref="fkGridEl"
            :instance="fkGrid"
            :columns="fkColumns"
            :rows="fkRows"
            :cell-editor="fkCellEditor"
            :header-labels="fkHeaderLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="fkChangedCells"
            :deleted-rows="fkDeletedRows"
            :data-epoch="edit.structureEpoch.value"
            :width-overrides="fkWidthOverrides"
            @update-width-overrides="fkWidthOverrides = $event"
            @cell-action="onFkAction"
            @paste="onFkPaste"
          />
        </div>
        <!-- the other facets are placeholders until their batches land -->
        <div v-else class="flex flex-1 items-center justify-center">
          <p class="text-3xs text-muted-foreground">{{ t('structure.comingSoon') }}</p>
        </div>
      </div>

      <!-- the write verb bar: the row verbs and the commit group at
           the grid's foot (the data tab's verb bar — one grammar); the
           row verbs speak the active facet's vocabulary, the undo
           stack follows it, the staged count rides beside the commit
           group. -->
      <UiVerbBar :contract="editContract" :undoable="onStackedFacet">
        <template v-if="onStackedFacet" #row-verbs>
          <UiButton
            v-if="activeSection === 'fields'"
            variant="ghost"
            size="sm"
            class="h-6"
            :disabled="editLocked"
            @click="onAddColumn"
          >
            <Plus class="size-3" />
            {{ t('structure.addColumn') }}
          </UiButton>
          <UiButton
            v-else-if="activeSection === 'indexes'"
            variant="ghost"
            size="sm"
            class="h-6"
            :disabled="editLocked"
            @click="onAddIndex"
          >
            <Plus class="size-3" />
            {{ t('structure.addIndex') }}
          </UiButton>
          <UiButton
            v-else
            variant="ghost"
            size="sm"
            class="h-6"
            :disabled="editLocked"
            @click="onAddForeignKey"
          >
            <Plus class="size-3" />
            {{ t('structure.addForeignKey') }}
          </UiButton>
          <UiButton
            v-if="activeSection === 'fields'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedFieldRows"
            @click="onDeleteSelectedFieldRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeField') }}
          </UiButton>
          <UiButton
            v-else-if="activeSection === 'indexes'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedIndexRows"
            @click="onDeleteSelectedIndexRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeIndex') }}
          </UiButton>
          <UiButton
            v-else
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedFkRows"
            @click="onDeleteSelectedFkRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeForeignKey') }}
          </UiButton>
        </template>
        <template #counts>
          <span
            v-if="edit.dirtyCount.value > 0"
            class="ml-1.5 font-mono text-2xs font-medium text-foreground"
          >
            {{ t('structure.changes', { count: edit.dirtyCount.value }) }}
          </span>
        </template>
      </UiVerbBar>

      <!-- plan band: the staged DDL's review surface (commit region's
           second piece), summoned by the rail's plan button — the read
           footer below stays last -->
      <StructurePlanPanel
        v-show="structurePlanPanelOpen"
        :sql="previewSql"
        :planning="edit.planning.value"
        :error="planErrorMessage"
      />

      <!-- readout footer: the last apply outcome, persistent until the
           next attempt — the plan's review surface reads in the band,
           the run's result reads here -->
      <UiReadoutBar resident :entries="readoutEntries" />
    </div>

    <!-- the editor's own cell verbs: clipboard, the row-level undo,
         and the row's seat verbs (add above, remove, move) -->
    <DraftCellMenu :entries="fieldsMenuItems" :scope="menu" @close="menu = null" />

    <!-- the index grid's cell verbs: the fields menu's shared vocabulary
         (clipboard, revert, add/insert/remove/restore) at index words -->
    <DraftCellMenu :entries="indexMenuItems" :scope="indexMenu" @close="indexMenu = null" />

    <!-- the foreign keys grid's cell verbs: the shared vocabulary at
         foreign key words -->
    <DraftCellMenu :entries="fkMenuItems" :scope="fkMenu" @close="fkMenu = null" />

    <!-- the key-parts popover: composes straight into the draft (the
         plan follows); closed by an outside press or Escape -->
    <IndexPartsOverlay
      v-if="partsPopover"
      :text="partsPopover.text"
      :columns="edit.original.value.map((candidate) => candidate.name)"
      :anchor="partsPopover.cell"
      @compose="onPartsCompose"
      @close="onPartsClose"
    />

    <!-- the reference popover: the same compose-through mind over the
         reference cell's text; the table word list reads this schema's
         tables, the column word list follows the referenced table -->
    <ForeignKeyPartsOverlay
      v-if="fkPopover"
      :text="fkPopover.text"
      :connection-id="props.tab.connectionId"
      :schema="props.tab.schema"
      :table="props.tab.table"
      :own-columns="edit.original.value.map((candidate) => candidate.name)"
      :anchor="fkPopover.cell"
      @compose="onFkCompose"
      @close="onFkPopoverClose"
    />

    <!-- apply failure: transient announcement; the reload keeps the
         grid on what actually landed -->
    <UiToast v-if="applyToast" :message="applyOutcome.text" @close="applyToast = false" />
  </div>
</template>
