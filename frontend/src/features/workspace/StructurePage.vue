<script setup lang="ts">
/**
 * A table's structure tab: the column-level structure editor's host.
 * The fields tab is the working grid (the draft staged from the current
 * columns — edits go into the buffer, the changed cells carry the
 * unsaved mark), the right panel stages the selected row's rare
 * attributes (same buffer), and the preview bar renders the server's
 * plan for the draft. Commit applies the reviewed statements; while it
 * runs the apply verb holds its loading state beside the stop verb — a
 * stop leaves what executed in effect.
 *
 * The three tabs' grids assemble through useStructureGrid (one call
 * per tab over the edit session's ledger instances) and their cell
 * menus through structureCellMenu; the tabs keep their own
 * projections and hooks (the fields tab's type compose and key marks,
 * the overlays' opening).
 */
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  CircleOff,
  Fingerprint,
  Key,
  Layers,
  ListTree,
  Plus,
  Quote,
  SquarePen,
  Trash2,
  TriangleAlert,
} from 'lucide-vue-next'
import Grid from '@/components/grid/Grid.vue'
import DraftCellMenu from '@/components/grid/draft/DraftCellMenu.vue'
import type { MenuItem, MenuScope } from '@/components/grid/draft/menu'
import type { CellEditorFn } from '@/components/grid/interaction/cellEditor'
import type { GridColumn } from '@/components/grid/contract'
import { cellSet, cellSetAdd, type CellSet } from '@/components/grid/cellSelection'
import { slotMoves, targetSlotAt } from '@/components/grid/rowMotion'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import StructurePlanPanel from './StructurePlanPanel.vue'
import UiToast from '@/components/ui/UiToast.vue'
import UiVerbBar from '@/components/ui/UiVerbBar.vue'
import UiReadoutBar from '@/components/ui/UiReadoutBar.vue'
import type { ReadoutEntry } from '@/components/ui/readoutBar'
import { useUndoKeys, type EditSessionContract } from '@/components/ui/verbBar'
import { rpcErrorMessage, structurePlanErrorMessage, structurePlanErrorTab } from '@/lib/errors'
import { delayedTrue } from '@/lib/delayedTrue'
import IndexPartsOverlay from './IndexPartsOverlay.vue'
import ForeignKeyPartsOverlay from './ForeignKeyPartsOverlay.vue'
import StructureAttributeForm from './StructureAttributeForm.vue'
import StructureOptionsForm, { type TableOptionStageField } from './StructureOptionsForm.vue'
import { ROW_HEIGHT } from '@/components/grid/columnSizing'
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
  foreignKeyRowValues,
} from '@/lib/foreignKeyGridColumns'
import {
  CHECK_COLUMN_SPEC,
  CHECK_FIELD_COLUMNS,
  CHECK_SELECTION_CLEAR_TEXT,
  CHECK_TEXT_COLUMNS,
  checkRowValues,
} from '@/lib/checkGridColumns'
import {
  TRIGGER_COLUMN_SPEC,
  TRIGGER_FIELD_COLUMNS,
  TRIGGER_SELECTION_CLEAR_TEXT,
  TRIGGER_TEXT_COLUMNS,
  triggerRowValues,
} from '@/lib/triggerGridColumns'
import { FK_ACTION_DDL_WORDS } from '@/lib/foreignKeyActions'
import { MYSQL_TYPE_OPTIONS, joinTypeText, splitTypeText, typeValueText } from '@/lib/mysqlTypes'
import { defaultCellText, defaultFromCellText } from '@/lib/mysqlDefaults'
import { unsignedInHead, withUnsignedInHead } from '@/lib/mysqlTypes'
import type { ForeignKeyMeta } from '@/api/metadata'
import type { StructureApplyResult } from '@/api/structure'
import { RpcError } from '@/api/rpc'
import type { StructureField } from '@/lib/structureDiff'
import type { StructureTab } from '@/stores/workspace'
import { useWorkspaceStore } from '@/stores/workspace'
import { useStructureEdit } from './useStructureEdit'
import { useStructureGrid, usePartsOpen } from './useStructureGrid'
import { structureCellMenu } from './structureCellMenu'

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
// apply flag is carried on the busy marker — the data tab's contract.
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
})
onDeactivated(() => endGripDrag?.())

// --- tabs: the editor's sub-tab strip -----------

const tabs = ['fields', 'indexes', 'foreignKeys', 'checks', 'triggers', 'options'] as const
type TabKey = (typeof tabs)[number]

const activeTab = ref<TabKey>('fields')

// --- the locks: loading and error hold the editing verbs (after a
// failed load the draft is empty, and an add staged against it would
// plan dropping every current column); a running apply gates the rest --

/** Loading and error states hold the editing verbs. */
const surfaceLocked = computed(() => edit.loading.value || edit.error.value !== '')

/** Every staging verb's gate: a locked surface or a running apply —
 *  edits staged during either are silently discarded by the trailing
 *  reload/rebuild. The grids' own stageGate projections combine the
 *  same two locks (editable minus busy), so the menus and the verbs
 *  share this one gate. */
const editLocked = computed(() => surfaceLocked.value || edit.applying.value)

// --- the fields tab: the draft as an editable grid ------------------

/** Attributes keeping the server's own words (the structure domain's
 * terms, not translated — same convention as the inspector's raw
 * values). Type reads as two columns — the family and its parameters
 * (Value); the unsigned modifier lives in the right panel's form.
 * Key sits after Default, Indexes after Key — the key toggle and the
 * index marks are different concepts and keep different columns. */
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
 *  its moved mark lives on the drag handle, the verb's own home. */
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
 *  labels use, so the two places read as one set of terms. */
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
    // A primary member's Null cell paints the derived state (NOT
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
 *  and the Indexes column's current projections (UNI/MUL), one glyph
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
  // The Indexes column paints the current mark minus the PRI word (the
  // key column owns it) — a current-row projection, new rows read empty.
  const mark = row.origin ? (edit.keyMarkByRow.value.get(row.id) ?? '') : ''
  return [
    row.name,
    withUnsignedInHead(type.head, false),
    typeValueText(row.type),
    // The Null column paints the rendered nullability — checked = the
    // constraint on; a primary member renders NOT NULL whatever its
    // draft flag says (the primary-derived state).
    !(row.nullable && !row.primary),
    // The Default cell paints the state's SQL text: the NULL marker
    // for no default, the two-quote literal for the empty string,
    // anything else as itself — no state shares another's text.
    defaultCellText(row.default),
    row.primary,
    mark === 'PRI' ? '' : mark,
    row.comment,
  ]
}

/** The type field's marks go on the cells that actually changed
 *  display: the family word (Type), the parameters (Value) — the
 *  unsigned modifier has no cell of its own (the right panel's
 *  checkbox), so it marks the family word. */
function addTypeMarks(changed: CellSet, row: number, row2: typeof edit.draft.value[number]): void {
  const live = edit.original.value.find((column) => column.name === row2.origin)
  if (!live) return
  const currentParts = splitTypeText(live.type)
  const rowParts = splitTypeText(row2.type)
  if (withUnsignedInHead(rowParts.head, false) !== withUnsignedInHead(currentParts.head, false)) {
    cellSetAdd(changed, row, 1)
  }
  if (typeValueText(row2.type) !== typeValueText(live.type)) {
    cellSetAdd(changed, row, 2)
  }
  if (unsignedInHead(rowParts.head) !== unsignedInHead(currentParts.head)) {
    cellSetAdd(changed, row, 1)
  }
}

/** The fields grid's unsaved mark (the type marks included); a new
 *  row marks all five fields. Mid-drag the set is empty: the active
 *  reordering's intermediate states are not intent, marks appear
 *  where the row settles. */
function fieldsChangedCellsOf(): CellSet {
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
}

// --- the fields grid's staging: two grids, one buffer ------------------

/** The Type and Value columns edit the one type field — a Type-cell
 *  text goes through the stash compose (families swap, parameters
 *  park and restore), a Value-cell text applies to the current head. */
function stageFieldCell(rowId: number, column: string, text: string): void {
  const row = edit.draft.value.find((candidate) => candidate.id === rowId)
  if (!row) return
  if (column === 'Type') {
    edit.stageField(row.id, 'type', text)
  } else if (column === 'Value') {
    edit.stageTypeParams(row.id, text)
  } else if (column === 'Default') {
    // The cell's reserved words map to their states; literals pass.
    edit.stageField(row.id, 'default', defaultFromCellText(text))
  } else {
    const field = columnToField[column]
    if (field) edit.stageField(row.id, field, text) // Key: read-only or checkbox
  }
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
    // derives NOT NULL from membership); the activation still arrives
    // here, so the verb filters it the way the Key column's
    // read-only marks do.
    if (!row.primary) edit.stageField(row.id, 'nullable', !row.nullable)
  } else if (payload.column === 'Key') {
    edit.stageField(row.id, 'primary', !row.primary)
  }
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
// staging every grid edit takes (the Default mapping included); the
// mirror's draft row, not the payload's grid row, addresses it.
watch(
  () => workspace.previewEdit,
  (request) => {
    if (!request || request.tabId !== props.tab.id) return
    workspace.previewEdit = null
    const rowIndex = mirrorDraftRow.value
    if (request.column === 'Type' || rowIndex === null || editLocked.value) return // the read-only mirror
    const row = edit.draft.value[rowIndex]
    if (row) stageFieldCell(row.id, request.column, request.text)
  },
)

// --- the fields grid's row drag: the grid's trailing handle column
// reports the press; the draft is the running preview — the grid reflows
// on every move, so the row itself is the drag ghost. A press without
// travel only selects the row. ---

const dragRowId = ref<number | null>(null)
let endGripDrag: (() => void) | null = null

// --- the row-verbs strip: a narrow column floating over the grid's
// left edge (the insert editor's convention — the eye goes there),
// following the grid's vertical scroll. ---

/** Run one order-changing verb with the settle slide: the pre-move ids
 *  are captured, the verb mutates, and the grid slides every displaced
 *  row from the position it just left (rowMotion.slotMoves handed to
 *  the grid in the same tick as the mutation — that tick is where the
 *  mid-flight residuals are sampled). */
function withSlotSlide(verb: () => void): void {
  const before = edit.draft.value.map((row) => row.id)
  verb()
  fieldsGridEl.value?.slideRows(slotMoves(before, edit.draft.value.map((row) => row.id)))
}

/** Rows whose position moved from the server's ordinal, by grid
 *  index — the handle verb's standing mark on the row tint. */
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
  edit.beginGesture('draft') // the whole drag is recorded as one action
  const startY = event.clientY
  let travelled = false
  const move = (e: PointerEvent): void => {
    if (!travelled && Math.abs(e.clientY - startY) < 3) return
    travelled = true
    const viewport = fieldsGridEl.value?.viewport
    if (!viewport) return
    // the viewport's top is row zero's unscrolled top; the scroll
    // offset carries the slot math back onto the content
    const target = targetSlotAt(
      e.clientY,
      viewport.getBoundingClientRect().top,
      viewport.scrollTop,
      edit.draft.value.length,
      ROW_HEIGHT,
    )
    withSlotSlide(() => edit.moveRowTo(rowId, target))
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    dragRowId.value = null
    endGripDrag = null
    edit.endGesture('draft') // the drag's one action is committed here
    edit.releasePlan() // the gesture's one replan
    // The settle cue on top of the slide: the row in its new position
    // breathes once (the reveal language, viewport untouched) while
    // its siblings finished their position-swap glide via
    // withSlotSlide above.
    if (travelled) {
      const index = edit.draft.value.findIndex((row) => row.id === rowId)
      if (index >= 0) fieldsGridEl.value?.breatheRow(index)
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

/** The trailing handle column's press, grid-row addressed → draft row. */
function onHandlePress(row: number, event: PointerEvent): void {
  const rowId = edit.draft.value[row]?.id
  if (rowId !== undefined) onGripPointerDown(event, rowId)
}

// --- the cell menu verbs the fields tab owns: the default states and
// the move verbs go through the shared factory's prepend/append
// slots ----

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

const fieldsMenuPrepend: MenuItem[] = [
  {
    verb: 'structure.menu.setDefaultNull',
    icon: CircleOff,
    visible: (scope) =>
      !editLocked.value && scope.column === 'Default' && defaultCellWritable(scope) && !scope.rowDeleted,
    label: () => t('cellMenu.setNull'),
    run: (scope) => menuStageDefault(scope.rowIndex, null),
  },
  {
    verb: 'structure.menu.setDefaultEmpty',
    icon: Quote,
    visible: (scope) => !editLocked.value && scope.column === 'Default' && !scope.rowDeleted,
    label: () => t('cellMenu.setEmptyString'),
    run: (scope) => menuStageDefault(scope.rowIndex, ''),
  },
]

const fieldsMenuAppend: MenuItem[] = [
  {
    verb: 'structure.menu.moveUp',
    icon: ArrowUp,
    visible: () => !editLocked.value,
    label: () => t('structure.menu.moveUp'),
    disabled: (scope) => !(scope.rowIndex > 0 && !scope.rowDeleted),
    run: (scope) => withSlotSlide(() => edit.moveRow(scope.rowId, -1)),
  },
  {
    verb: 'structure.menu.moveDown',
    icon: ArrowDown,
    visible: () => !editLocked.value,
    label: () => t('structure.menu.moveDown'),
    disabled: (scope) => !(scope.rowIndex < edit.draft.value.length - 1 && !scope.rowDeleted),
    run: (scope) => withSlotSlide(() => edit.moveRow(scope.rowId, 1)),
  },
]

// --- the cell menus (one factory per tab) -----------------------------

const fieldsMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.fieldsLedger.epoch.value,
  rowAt: (rowIndex) => {
    const row = edit.draft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  fieldOf: (column) => columnToField[column] ?? null,
  stagedFieldsOf: (rowId) => edit.changedFieldsByRow.value.get(rowId) ?? new Set(),
  add: () => {
    edit.addColumn()
  },
  insertBefore: (rowId) => edit.insertColumnBefore(rowId),
  removeOne: (rowId) => edit.stageDelete(rowId),
  removeMany: (ids) => edit.stageDeletes(ids),
  restoreOne: (rowId) => edit.unstageDelete(rowId),
  restoreMany: (ids) => edit.unstageDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageField(rowId, field),
  unstageCells: (cells) => {
    edit.runGesture('draft', () => {
      for (const cell of cells) edit.unstageField(cell.rowId, cell.field)
    })
  },
  pasteIntoCell: (scope) => fieldsPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addField',
    insert: 'structure.menu.insertField',
    remove: 'structure.menu.removeField',
    removeMany: 'structure.menu.removeFields',
    restoreMany: 'structure.menu.restoreFields',
    undelete: 'structure.undeleteField',
  },
  prepend: fieldsMenuPrepend,
  append: fieldsMenuAppend,
})
const { scope: fieldsMenuScope, open: openFieldsMenu, items: fieldsMenuItems, stale: fieldsMenuStale } = fieldsMenu

// --- apply: the standing preview is the review; submit runs it -----

/** A data-loss plan holds the apply behind one confirm — the dialog
 *  stays up until answered (a stray backdrop press must not dismiss
 *  it). The confirm names the plan it answered: a draft that moved
 *  while the dialog stood (the dialog locks the pointer, not the
 *  keyboard — an undo shortcut still replans) is a new plan, so the
 *  proceed verb checks the hash and refuses rather than running a
 *  plan the user never saw. */
const confirmLoss = ref(false)
/** The hash of the plan the dialog answered to. */
const confirmLossHash = ref('')

/** The last apply run's outcome — the readout footer's resident line:
 *  a clean run reads the applied count, failure and stop read their
 *  own words; before the first run the line reads the not-yet word. */
const applyOutcome = ref<{ text: string; failed: boolean }>({ text: '', failed: false })
// The toast's own visibility: closing it hides the announcement, the
// footer line keeps the outcome until the next attempt replaces it.
const applyToast = ref(false)

// Readout footer: one resident line, the last run's outcome — empty
// until the first run (the plan bar above reviews ahead, this line
// keeps the run's result).
const readoutEntries = computed<ReadoutEntry[]>(() => [
  {
    text: applyOutcome.value.text,
    tone: applyOutcome.value.failed ? 'error' : undefined,
  },
])

/** The inspector panels on this table are stale the moment a run
 *  changed anything — signal them alongside the editor's own refetch. */
function bumpApplied(): void {
  workspace.bumpStructureApplied({
    connectionId: props.tab.connectionId,
    schema: props.tab.schema,
    table: props.tab.table,
  })
}

/** Submit: apply the current plan (the server reconciles its hash). A
 *  data-loss plan stops here once behind the confirm dialog; the
 *  confirm re-enters as the run itself. A clean run reloads silently
 *  (the footer keeps the applied count); a failed or stopped one
 *  announces through the toast — the reload then shows what actually
 *  took effect. A refused submit (the draft moved after the plan) is
 *  not a failure: it replans and announces through a neutral toast. */
async function applyDraft(): Promise<void> {
  const plan = edit.plan.value
  if (!plan || edit.planning.value || edit.applying.value) return
  if (edit.planHasDrop.value && !confirmLoss.value) {
    confirmLossHash.value = plan.confirm_hash
    confirmLoss.value = true
    return
  }
  if (confirmLoss.value && plan.confirm_hash !== confirmLossHash.value) {
    // The draft moved while the dialog stood (the dialog locks the
    // pointer, not the keyboard — an undo shortcut still works), so
    // the plan under the confirm is a new one. The user's answer
    // names the old plan, so the run never happens; the draft's own
    // watch already replanned, the notice says the same as any
    // refused submit.
    confirmLoss.value = false
    applyOutcome.value = { text: t('structure.planStale'), failed: false }
    applyToast.value = true
    return
  }
  confirmLoss.value = false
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
  if (result === null && reason === '') {
    // The refusal replanned; the fresh plan answers for itself — no
    // error readout, only the notice.
    applyOutcome.value = { text: t('structure.planStale'), failed: false }
    applyToast.value = true
    return
  }
  // Reload only when the current shape moved: an applied step changed it,
  // and a stopped run's steps may have taken effect despite the kill.
  // A failed run with nothing applied left the table as it was — the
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

// --- the edit verb bar's contract: the tab-routed undo stack; the
//     page's locks merge into the gates ---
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

const checksContract: EditSessionContract = {
  ...fieldsContract,
  canUndo: computed(() => !editLocked.value && edit.canUndoChecks.value),
  canRedo: computed(() => !editLocked.value && edit.canRedoChecks.value),
  undo: () => edit.undoChecks(),
  redo: () => edit.redoChecks(),
}

const triggersContract: EditSessionContract = {
  ...fieldsContract,
  canUndo: computed(() => !editLocked.value && edit.canUndoTriggers.value),
  canRedo: computed(() => !editLocked.value && edit.canRedoTriggers.value),
  undo: () => edit.undoTriggers(),
  redo: () => edit.redoTriggers(),
}

const editContract = computed(() =>
  activeTab.value === 'fields'
    ? fieldsContract
    : activeTab.value === 'indexes'
      ? indexesContract
      : activeTab.value === 'foreignKeys'
        ? foreignKeysContract
        : activeTab.value === 'checks'
          ? checksContract
          : activeTab.value === 'options'
            ? fieldsContract // options ride the fields ledger — one undo domain behind one ALTER
            : triggersContract,
)
const onGridTab = computed(
  () =>
    activeTab.value === 'fields' ||
    activeTab.value === 'indexes' ||
    activeTab.value === 'foreignKeys' ||
    activeTab.value === 'checks' ||
    activeTab.value === 'triggers',
)

useUndoKeys(
  () => editContract.value,
  () => props.tab.id === workspace.activeTabId,
)

/** The fields grid's assembly: the machine instance, the marks, the
 *  walks, and the row verbs over the fields ledger. */
const {
  gridEl: fieldsGridEl,
  grid: fieldsGrid,
  rows: fieldsRows,
  deletedRows: fieldsDeletedRows,
  changedCells: fieldsChangedCells,
  widthOverrides: fieldsWidthOverrides,
  addWithReveal: addFieldWithReveal,
  hasSelectedRows: hasSelectedFieldRows,
  deleteSelected: deleteSelectedFieldRows,
  pasteIntoCell: fieldsPasteIntoCell,
  onPaste: onFieldsGridPaste,
} = useStructureGrid({
  ledger: edit.fieldsLedger,
  columns: structureColumns,
  rowsOf: rowOf,
  changedCells: fieldsChangedCellsOf,
  editor: structureCellEditor,
  cellIcon: structureCellIcon,
  headerLabels: structureHeaderLabels,
  widthOverrides: { Type: 140, Value: 80, Null: 70, Key: 44, Indexes: 44, Default: 150 },
  movedRows: () => movedRows.value,
  textColumns: columnToField,
  clearText: {
    Value: '',
    Default: '',
    Comment: '',
  },
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellFocus: onGridFocus,
    cellActivate: ({ row, column }) => {
      const col = structureColumns[column]
      if (col) onGridToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openFieldsMenu(payload),
  },
  stageCell: stageFieldCell,
})

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view (the data tab's add verb's same
 *  reveal — the bar sits fixed, the row may sit outside the visible
 *  viewport). */
function onAddColumn(): void {
  addFieldWithReveal(() => edit.addColumn())
}

/** The selected row's current column — the attribute form's untouched
 *  baseline (fallback values and staged marks read it). */
function currentColumnOf(row: { origin: string | null }): {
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

// --- the options form: table-level attributes through the same buffer
// the grids stage into (the comment's ledger path included) ---

const optionValues = computed(() => ({
  engine: edit.tableEngine.value,
  charset: edit.tableCharset.value,
  collation: edit.tableCollation.value,
  rowFormat: edit.tableRowFormat.value,
  autoIncrement: edit.tableAutoIncrement.value,
  comment: edit.tableComment.value,
}))
const optionOriginals = computed(() => ({
  ...edit.originalTableOptions.value,
  comment: edit.originalTableComment.value,
}))

function onOptionStage(field: TableOptionStageField, value: string): void {
  if (editLocked.value) return
  if (field === 'tableComment') {
    edit.tableComment.value = value
    return
  }
  edit.stageTableOption(field, value)
}

// --- the indexes tab: the secondary indexes as an editable grid -----
// The grid's columns, slot maps, and the text verbs' mappings derive
// from the spec in lib/indexGridColumns — one entry per column.

const indexColumns: GridColumn[] = INDEX_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

const INDEX_KIND_OPTIONS: readonly string[] = ['BTREE', 'HASH', 'FULLTEXT', 'SPATIAL']

/** Header labels — the index grid's siblings of the structure.fields
 *  terms. */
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

const indexCellEditor: CellEditorFn = (column) => {
  if (column.name === 'Kind') return { kind: 'combobox', options: INDEX_KIND_OPTIONS }
  if (column.name === 'Unique') return { kind: 'checkbox' }
  // The parts cell: a plain text editor with the key-parts popover's
  // action entry (the calendar button's decoration pattern).
  if (column.name === 'Columns') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.indexes.editParts') } }
  }
  return null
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

/** The spanning-selection's text verbs stage by row id — a paste that
 *  grew the draft stages the row it grew, not the walked index. */
function stageIndexCell(rowId: number, column: string, text: string): void {
  const field = INDEX_TEXT_COLUMNS[column]
  const row = edit.indexDraft.value.find((candidate) => candidate.id === rowId)
  if (!field || !row || row.deleted) return
  edit.stageIndexField(row.id, field, text)
}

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

const indexMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.indexLedger.epoch.value,
  rowAt: (rowIndex) => {
    const row = edit.indexDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  fieldOf: (column) => INDEX_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedIndexFields,
  add: () => {
    edit.addIndex()
  },
  insertBefore: (rowId) => edit.insertIndexBefore(rowId),
  removeOne: (rowId) => edit.stageIndexDelete(rowId),
  removeMany: (ids) => edit.stageIndexDeletes(ids),
  restoreOne: (rowId) => edit.unstageIndexDelete(rowId),
  restoreMany: (ids) => edit.unstageIndexDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageIndexField(rowId, field),
  unstageCells: (cells) => {
    edit.runGesture('index', () => {
      for (const cell of cells) edit.unstageIndexField(cell.rowId, cell.field)
    })
  },
  pasteIntoCell: (scope) => indexPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addIndex',
    insert: 'structure.menu.insertIndex',
    remove: 'structure.menu.removeIndex',
    removeMany: 'structure.menu.removeIndexes',
    restoreMany: 'structure.menu.restoreIndexes',
    undelete: 'structure.undeleteIndex',
  },
})
const { scope: indexMenuScope, open: openIndexMenu, items: indexMenuItems, stale: indexMenuStale } = indexMenu

/** The key-parts popover's opening state machine (the columns cell's
 *  action entry); every compose stages into the draft. */
const partsOpen = usePartsOpen({
  column: 'Columns',
  rowAt: (rowIndex) => edit.indexDraft.value[rowIndex],
  textOf: (rowId) => edit.indexDraft.value.find((row) => row.id === rowId)?.partsText ?? '',
  compose: (rowId, text) => edit.stageIndexField(rowId, 'parts', text),
})
const {
  open: partsPopover,
  toggle: onIndexAction,
  compose: onPartsCompose,
  close: onPartsClose,
} = partsOpen

/** The indexes grid's assembly (the engine ref comes from the tab's
 *  template binding). */
const indexGridEl = ref<InstanceType<typeof Grid> | null>(null)
const {
  grid: indexGrid,
  rows: indexRows,
  deletedRows: indexDeletedRows,
  changedCells: indexChangedCells,
  widthOverrides: indexWidthOverrides,
  addWithReveal: addIndexWithReveal,
  hasSelectedRows: hasSelectedIndexRows,
  deleteSelected: deleteSelectedIndexRows,
  pasteIntoCell: indexPasteIntoCell,
  onPaste: onIndexGridPaste,
} = useStructureGrid({
  ledger: edit.indexLedger,
  gridEl: indexGridEl,
  columns: indexColumns,
  rowsOf: indexRowOf,
  changedSlotsOf: (row) => {
    const change = edit.indexChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.index.id === row.id) ||
        ((candidate.kind === 'redefine' || candidate.kind === 'rename') &&
          candidate.index.id === row.id),
    )
    if (!change || change.kind === 'drop') return []
    if (change.kind === 'add') return 'all'
    if (change.kind === 'rename') return [INDEX_FIELD_COLUMNS.name] // the rename's own cell
    return change.fields
      .map((field) => INDEX_FIELD_COLUMNS[field])
      .filter((column): column is number => column !== undefined)
  },
  editor: indexCellEditor,
  headerLabels: indexHeaderLabels,
  widthOverrides: { Kind: 90, Unique: 70, Columns: 220 },
  pasteAdd: () => edit.addIndex(),
  textColumns: INDEX_TEXT_COLUMNS,
  clearText: INDEX_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellActivate: ({ row, column }) => {
      const col = indexColumns[column]
      if (col) onIndexToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openIndexMenu(payload),
  },
  stageCell: stageIndexCell,
})

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view. */
function onAddIndex(): void {
  addIndexWithReveal(() => edit.addIndex())
}

// --- the foreign keys tab: the constraint aggregates as an
// editable grid — the index grid's verbs with foreign key words ---
// The grid's columns and mappings derive from the spec in
// lib/foreignKeyGridColumns — one entry per column.

const fkColumns: GridColumn[] = FOREIGN_KEY_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

const FK_ACTION_OPTIONS: readonly string[] = FK_ACTION_DDL_WORDS

/** Header labels — the foreign keys grid's own terms. */
const fkHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.foreignKeys.name'),
  Columns: t('structure.foreignKeys.columns'),
  Reference: t('structure.foreignKeys.reference'),
  'On Update': t('structure.foreignKeys.onUpdate'),
  'On Delete': t('structure.foreignKeys.onDelete'),
}))

function foreignKeyLiveOf(row: { origin: string | null }): ForeignKeyMeta | undefined {
  if (row.origin === null) return undefined
  return edit.originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
}

/** The draft row's cell values via the column spec's single
 *  projection — the staged actions render in their DDL spellings, the
 *  untouched ones carry the current values. */
function fkRowOf(row: typeof edit.fkDraft.value[number]): unknown[] {
  return foreignKeyRowValues(
    {
      name: row.name,
      columnsText: row.columns.join(', '),
      referenceText: row.referenceText,
      onUpdate: row.onUpdate,
      onDelete: row.onDelete,
    },
    foreignKeyLiveOf(row),
  )
}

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
  // entry (the parts cell's decoration pattern).
  if (column.name === 'Reference') {
    return { kind: 'text', action: { icon: ListTree, title: t('structure.foreignKeys.reference') } }
  }
  return null
}

/** The columns cell's word list: this table's own columns. */
const fkColumnOptions = computed(() => edit.original.value.map((column) => column.name))

/** The columns cell's text splits back into the draft's column list —
 *  top-level commas only; an unparsable token keeps its raw text (the
 *  plan judges). */
function splitColumnList(text: string): string[] {
  return text
    .split(',')
    .map((column) => column.trim())
    .filter((column) => column !== '')
}

/** The spanning-selection's text verbs stage by row id. */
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

/** The staged-away fk fields, from the fk diff. */
function stagedFkFields(rowId: number): Set<string> {
  for (const change of edit.fkChanges.value) {
    if (change.kind === 'redefine' && change.fk.id === rowId) {
      return new Set(change.fields)
    }
  }
  return new Set()
}

const fkMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.fkLedger.epoch.value,
  rowAt: (rowIndex) => {
    const row = edit.fkDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  fieldOf: (column) => FOREIGN_KEY_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedFkFields,
  add: () => {
    edit.addForeignKey()
  },
  insertBefore: (rowId) => edit.insertForeignKeyBefore(rowId),
  removeOne: (rowId) => edit.stageForeignKeyDelete(rowId),
  removeMany: (ids) => edit.stageForeignKeyDeletes(ids),
  restoreOne: (rowId) => edit.unstageForeignKeyDelete(rowId),
  restoreMany: (ids) => edit.unstageForeignKeyDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageForeignKeyField(rowId, field),
  unstageCells: (cells) => {
    edit.runGesture('fk', () => {
      for (const cell of cells) edit.unstageForeignKeyField(cell.rowId, cell.field)
    })
  },
  pasteIntoCell: (scope) => fkPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addForeignKey',
    insert: 'structure.menu.insertForeignKey',
    remove: 'structure.menu.removeForeignKey',
    removeMany: 'structure.menu.removeForeignKeys',
    restoreMany: 'structure.menu.restoreForeignKeys',
    undelete: 'structure.undeleteForeignKey',
  },
})
const { scope: fkMenuScope, open: openFkMenu, items: fkMenuItems, stale: fkMenuStale } = fkMenu

/** The reference popover's opening state machine (the reference cell's
 *  action entry); every compose stages into the draft. */
const fkOpen = usePartsOpen({
  column: 'Reference',
  rowAt: (rowIndex) => edit.fkDraft.value[rowIndex],
  textOf: (rowId) => edit.fkDraft.value.find((row) => row.id === rowId)?.referenceText ?? '',
  compose: (rowId, text) => edit.stageForeignKeyField(rowId, 'reference', text),
})
const {
  open: fkPopover,
  toggle: onFkAction,
  compose: onFkCompose,
  close: onFkPopoverClose,
} = fkOpen

/** The foreign keys grid's assembly (the engine ref comes from the
 *  tab's template binding). */
const fkGridEl = ref<InstanceType<typeof Grid> | null>(null)
const {
  grid: fkGrid,
  rows: fkRows,
  deletedRows: fkDeletedRows,
  changedCells: fkChangedCells,
  widthOverrides: fkWidthOverrides,
  addWithReveal: addForeignKeyWithReveal,
  hasSelectedRows: hasSelectedFkRows,
  deleteSelected: deleteSelectedFkRows,
  pasteIntoCell: fkPasteIntoCell,
  onPaste: onFkGridPaste,
} = useStructureGrid({
  ledger: edit.fkLedger,
  gridEl: fkGridEl,
  columns: fkColumns,
  rowsOf: fkRowOf,
  changedSlotsOf: (row) => {
    const change = edit.fkChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.fk.id === row.id) ||
        (candidate.kind === 'redefine' && candidate.fk.id === row.id),
    )
    if (!change || change.kind === 'drop') return []
    if (change.kind === 'add') return 'all'
    return change.fields
      .map((field) => FOREIGN_KEY_FIELD_COLUMNS[field])
      .filter((column): column is number => column !== undefined)
  },
  editor: fkCellEditor,
  headerLabels: fkHeaderLabels,
  pasteAdd: () => edit.addForeignKey(),
  textColumns: FOREIGN_KEY_TEXT_COLUMNS,
  clearText: FOREIGN_KEY_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellMenu: (payload) => openFkMenu(payload),
  },
  stageCell: stageFkCell,
})

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view. */
function onAddForeignKey(): void {
  addForeignKeyWithReveal(() => edit.addForeignKey())
}

// --- the checks tab: the check constraints as an editable grid -------
// The foreign keys grid's verbs with check words — MySQL renders any
// definition change as a drop+add pair (the narrow ALTER CHECK runs
// for the isolated enforcement flip, the plan bar's business). The
// grid's columns and mappings derive from the spec in
// lib/checkGridColumns — one entry per column.

const checkColumns: GridColumn[] = CHECK_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

/** Header labels — the checks grid's own terms. */
const checkHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.checks.name'),
  Expression: t('structure.checks.expression'),
  Enforced: t('structure.checks.enforced'),
}))

/** The draft row's cell values via the column spec's single
 *  projection — the untouched enforced carries the current flag, a
 *  brand-new row reads the server default (enforced). */
function checkRowOf(row: typeof edit.checkDraft.value[number]): unknown[] {
  const live = edit.originalChecks.value.find((check) => check.name === row.origin)
  return checkRowValues(row, live)
}

const checkCellEditor: CellEditorFn = (column) => {
  if (column.name === 'Enforced') return { kind: 'checkbox' }
  // Name and Expression edit as plain text — the condition is opaque,
  // no popover (the plan and the database judge it).
  return null
}

/** A direct toggle from the checkbox column — Enforced flips the
 *  flag (the only column that emits this; the editor mapping says
 *  so). The cell's value reads the draft's stage over the current value; a
 *  brand-new row reads the server default. */
function onCheckToggle(payload: { row: number; column: string }): void {
  if (editLocked.value) return
  const row = edit.checkDraft.value[payload.row]
  if (!row) return
  if (payload.column === 'Enforced') {
    const live = edit.originalChecks.value.find((check) => check.name === row.origin)
    const current = row.enforced ?? live?.enforced ?? true
    edit.stageCheckField(row.id, 'enforced', !current)
  }
}

/** The spanning-selection's text verbs stage by row id. */
function stageCheckCell(rowId: number, column: string, text: string): void {
  const field = CHECK_TEXT_COLUMNS[column]
  const row = edit.checkDraft.value.find((candidate) => candidate.id === rowId)
  if (!field || !row || row.deleted) return
  edit.stageCheckField(row.id, field, text)
}

/** The staged-away check fields, from the check diff. */
function stagedCheckFields(rowId: number): Set<string> {
  for (const change of edit.checkChanges.value) {
    if (change.kind === 'redefine' && change.check.id === rowId) {
      return new Set(change.fields)
    }
  }
  return new Set()
}

const checkMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.checksLedger.epoch.value,
  rowAt: (rowIndex) => {
    const row = edit.checkDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  fieldOf: (column) => CHECK_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedCheckFields,
  add: () => {
    edit.addCheck()
  },
  insertBefore: (rowId) => edit.insertCheckBefore(rowId),
  removeOne: (rowId) => edit.stageCheckDelete(rowId),
  removeMany: (ids) => edit.stageCheckDeletes(ids),
  restoreOne: (rowId) => edit.unstageCheckDelete(rowId),
  restoreMany: (ids) => edit.unstageCheckDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageCheckField(rowId, field),
  unstageCells: (cells) => {
    edit.runGesture('check', () => {
      for (const cell of cells) edit.unstageCheckField(cell.rowId, cell.field)
    })
  },
  pasteIntoCell: (scope) => checkPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addCheck',
    insert: 'structure.menu.insertCheck',
    remove: 'structure.menu.removeCheck',
    removeMany: 'structure.menu.removeChecks',
    restoreMany: 'structure.menu.restoreChecks',
    undelete: 'structure.undeleteCheck',
  },
})
const { scope: checkMenuScope, open: openCheckMenu, items: checkMenuItems, stale: checkMenuStale } = checkMenu

/** The checks grid's assembly (the engine ref comes from the tab's
 *  template binding). */
const checkGridEl = ref<InstanceType<typeof Grid> | null>(null)
const {
  grid: checkGrid,
  rows: checkRows,
  deletedRows: checkDeletedRows,
  changedCells: checkChangedCells,
  widthOverrides: checkWidthOverrides,
  addWithReveal: addCheckWithReveal,
  hasSelectedRows: hasSelectedCheckRows,
  deleteSelected: deleteSelectedCheckRows,
  pasteIntoCell: checkPasteIntoCell,
  onPaste: onCheckGridPaste,
} = useStructureGrid({
  ledger: edit.checksLedger,
  gridEl: checkGridEl,
  columns: checkColumns,
  rowsOf: checkRowOf,
  changedSlotsOf: (row) => {
    const change = edit.checkChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.check.id === row.id) ||
        (candidate.kind === 'redefine' && candidate.check.id === row.id),
    )
    if (!change || change.kind === 'drop') return []
    if (change.kind === 'add') return 'all'
    return change.fields
      .map((field) => CHECK_FIELD_COLUMNS[field])
      .filter((column): column is number => column !== undefined)
  },
  editor: checkCellEditor,
  headerLabels: checkHeaderLabels,
  widthOverrides: { Expression: 320, Enforced: 80 },
  pasteAdd: () => edit.addCheck(),
  textColumns: CHECK_TEXT_COLUMNS,
  clearText: CHECK_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellActivate: ({ row, column }) => {
      const col = checkColumns[column]
      if (col) onCheckToggle({ row, column: col.name })
    },
    cellMenu: (payload) => openCheckMenu(payload),
  },
  stageCell: stageCheckCell,
})

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view. */
function onAddCheck(): void {
  addCheckWithReveal(() => edit.addCheck())
}

// --- the triggers tab: the triggers as an editable grid ----------------
// The checks grid's verbs with trigger words — MySQL renders any
// change as a standalone DROP+CREATE pair of statements (the slot
// restore pins the recreated trigger's execution order, the plan
// bar's business). The grid's columns and mappings derive from the
// spec in lib/triggerGridColumns — one entry per column.

const triggerColumns: GridColumn[] = TRIGGER_COLUMN_SPEC.map(
  ({ name }): GridColumn => ({ name, type: 'text' }),
)

/** Header labels — the triggers grid's own terms. */
const triggerHeaderLabels = computed<Record<string, string>>(() => ({
  Name: t('structure.triggers.name'),
  Timing: t('structure.triggers.timing'),
  Event: t('structure.triggers.event'),
  Definition: t('structure.triggers.definition'),
}))

/** The draft row's cell values via the column spec's single
 *  projection — every field stages what it shows (no untouched
 *  stand-in, unlike the checks grid's enforced). */
function triggerRowOf(row: typeof edit.triggerDraft.value[number]): unknown[] {
  return triggerRowValues(row)
}

const triggerCellEditor: CellEditorFn = () => {
  // All four columns edit as plain text — the body is opaque, no
  // popover (the plan and the database judge it).
  return null
}

/** The spanning-selection's text verbs stage by row id. */
function stageTriggerCell(rowId: number, column: string, text: string): void {
  const field = TRIGGER_TEXT_COLUMNS[column]
  const row = edit.triggerDraft.value.find((candidate) => candidate.id === rowId)
  if (!field || !row || row.deleted) return
  edit.stageTriggerField(row.id, field, text)
}

/** The staged-away trigger fields, from the trigger diff. */
function stagedTriggerFields(rowId: number): Set<string> {
  for (const change of edit.triggerChanges.value) {
    if (change.kind === 'redefine' && change.trigger.id === rowId) {
      return new Set(change.fields)
    }
  }
  return new Set()
}

const triggerMenu = structureCellMenu({
  t,
  locked: () => surfaceLocked.value,
  stageable: () => !editLocked.value,
  stamp: () => edit.triggersLedger.epoch.value,
  rowAt: (rowIndex) => {
    const row = edit.triggerDraft.value[rowIndex]
    return row ? { id: row.id, deleted: row.deleted === true, isNew: row.origin === null } : null
  },
  fieldOf: (column) => TRIGGER_TEXT_COLUMNS[column] ?? null,
  stagedFieldsOf: stagedTriggerFields,
  add: () => {
    edit.addTrigger()
  },
  insertBefore: (rowId) => edit.insertTriggerBefore(rowId),
  removeOne: (rowId) => edit.stageTriggerDelete(rowId),
  removeMany: (ids) => edit.stageTriggerDeletes(ids),
  restoreOne: (rowId) => edit.unstageTriggerDelete(rowId),
  restoreMany: (ids) => edit.unstageTriggerDeletes(ids),
  unstageCell: (rowId, field) => edit.unstageTriggerField(rowId, field),
  unstageCells: (cells) => {
    edit.runGesture('trigger', () => {
      for (const cell of cells) edit.unstageTriggerField(cell.rowId, cell.field)
    })
  },
  pasteIntoCell: (scope) => triggerPasteIntoCell(scope),
  words: {
    add: 'structure.menu.addTrigger',
    insert: 'structure.menu.insertTrigger',
    remove: 'structure.menu.removeTrigger',
    removeMany: 'structure.menu.removeTriggers',
    restoreMany: 'structure.menu.restoreTriggers',
    undelete: 'structure.undeleteTrigger',
  },
})
const { scope: triggerMenuScope, open: openTriggerMenu, items: triggerMenuItems, stale: triggerMenuStale } = triggerMenu

/** The triggers grid's assembly (the engine ref comes from the tab's
 *  template binding). */
const triggerGridEl = ref<InstanceType<typeof Grid> | null>(null)
const {
  grid: triggerGrid,
  rows: triggerRows,
  deletedRows: triggerDeletedRows,
  changedCells: triggerChangedCells,
  widthOverrides: triggerWidthOverrides,
  addWithReveal: addTriggerWithReveal,
  hasSelectedRows: hasSelectedTriggerRows,
  deleteSelected: deleteSelectedTriggerRows,
  pasteIntoCell: triggerPasteIntoCell,
  onPaste: onTriggerGridPaste,
} = useStructureGrid({
  ledger: edit.triggersLedger,
  gridEl: triggerGridEl,
  columns: triggerColumns,
  rowsOf: triggerRowOf,
  changedSlotsOf: (row) => {
    const change = edit.triggerChanges.value.find(
      (candidate) =>
        (candidate.kind === 'add' && candidate.trigger.id === row.id) ||
        (candidate.kind === 'redefine' && candidate.trigger.id === row.id),
    )
    if (!change || change.kind === 'drop') return []
    if (change.kind === 'add') return 'all'
    return change.fields
      .map((field) => TRIGGER_FIELD_COLUMNS[field])
      .filter((column): column is number => column !== undefined)
  },
  editor: triggerCellEditor,
  headerLabels: triggerHeaderLabels,
  widthOverrides: { Definition: 320 },
  pasteAdd: () => edit.addTrigger(),
  textColumns: TRIGGER_TEXT_COLUMNS,
  clearText: TRIGGER_SELECTION_CLEAR_TEXT,
  editable: () => !surfaceLocked.value,
  busy: () => edit.applying.value,
  editLocked: () => editLocked.value,
  events: {
    cellMenu: (payload) => openTriggerMenu(payload),
  },
  stageCell: stageTriggerCell,
})

/** The verb bar's row add — the same gate as every staging entry; the
 *  new tail row reveals into view. */
function onAddTrigger(): void {
  addTriggerWithReveal(() => edit.addTrigger())
}

// --- the staged plan and its dock mirror -----------------------------

/** The whole plan as one runnable script — the dock's plan-view
 *  document and the copy-all payload, same text. */
const previewSql = computed(() =>
  (edit.plan.value?.statements ?? []).map((statement) => statement.sql).join('\n'),
)

const planErrorMessage = computed(() =>
  edit.planError.value ? structurePlanErrorMessage(edit.planError.value) : '',
)
// The refused draft's home tab: the tab strip dots it, so a refusal
// staged on a tab the reader has since left still names its owner.
const planErrorTab = computed(() =>
  edit.planError.value ? structurePlanErrorTab(edit.planError.value) : null,
)
</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col bg-card"
    :class="edit.applying.value ? 'cursor-progress' : ''"
  >
    <div class="flex min-h-0 flex-1 flex-col">
      <!-- tab strip: the inspector's sub-view pattern (quiet
           pills, accent on the active one); a running apply pins the
           panel below inert (pointer-events off, the cursor carries
           the progress word). The row verbs and the commit verbs share
           the verb bar at the grid's foot (the data tab's), the row
           drag handle lives in the grid's gutter -->
      <div
        class="flex h-7 shrink-0 items-center gap-1 border-b border-border px-2"
        :class="edit.applying.value ? 'pointer-events-none' : ''"
      >
        <button
          v-for="tab in tabs"
          :key="tab"
          class="relative flex h-5 cursor-pointer items-center rounded px-2 text-2xs"
          :class="
            activeTab === tab
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          @click="activeTab = tab"
        >
          <span
            v-if="planErrorTab === tab"
            class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-error"
          />
          {{ t(`structure.tabs.${tab}`) }}
        </button>
      </div>

      <!-- upper region: the grid's main content (the working list) — the
           body of the tab, always open -->
      <div
        class="flex min-h-0 flex-1 flex-col"
        :class="edit.applying.value ? 'pointer-events-none' : ''"
      >
        <UiStateBlock
          v-if="activeTab === 'fields' && edit.error.value"
          :message="edit.error.value"
          tone="error"
          mono
          :action-label="t('workspace.refresh')"
          @action="void edit.load()"
        />
        <!-- The grid stays mounted across a reload (its stale draft
             holds the layout in place — no unmount/remount flash); the
             slow load paints over it, the fast one swaps data in
             place. The selected field's rare attributes live in the
             right panel, the grid's own header line continued (same
             muted bar, the selected field's name in its place); the
             row verbs live in the verb bar below, the row drag handle
             in the grid's gutter. -->
        <div v-else-if="activeTab === 'fields'" class="flex min-h-0 flex-1">
          <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <Grid
              ref="fieldsGridEl"
              :instance="fieldsGrid"
              :columns="structureColumns"
              :rows="fieldsRows"
              :cell-editor="structureCellEditor"
              :cell-icon="structureCellIcon"
              :header-labels="structureHeaderLabels"
              :corner-menu="false"
              :row-numbers="false"
              :header-types="false"
              :header-comments="false"
              :changed-cells="fieldsChangedCells"
              :deleted-rows="fieldsDeletedRows"
              :data-epoch="edit.fieldsEpoch.value"
              :width-overrides="fieldsWidthOverrides"
              :row-handle="t('structure.dragRow')"
              @update-width-overrides="fieldsWidthOverrides = $event"
              @handle-press="onHandlePress"
              @paste="onFieldsGridPaste"
            />
            <UiOverlay v-if="loadingPaint" class="text-xs text-muted-foreground">
              {{ t('workspace.loading') }}
            </UiOverlay>
          </div>
          <!-- the attributes panel: a resident shell — the empty state
               is a caption, not an absence (the grid's width never
               jumps on selection). The header line continues the grid
               header's own presentation: the height comes from the grid
               instance's exposed headerHeight (one source, no drift);
               the muted bar, the mono semibold label, and the bottom
               rule are the header row's presentation in Grid.vue's template —
               a change there is a change here. -->
          <aside class="flex w-72 shrink-0 flex-col border-l border-border">
            <div
              class="flex shrink-0 items-center border-b border-border bg-muted/75 px-2"
              :style="{ height: fieldsGridEl?.headerHeight ?? '1.75rem' }"
            >
              <span class="truncate font-mono text-xs font-semibold text-foreground">
                {{ edit.selectedRow.value?.name ?? t('structure.shared.attributes') }}
              </span>
            </div>
            <div class="flex min-h-0 flex-1 flex-col overflow-auto">
              <StructureAttributeForm
                v-if="edit.selectedRow.value"
                :row="edit.selectedRow.value"
                :live="currentColumnOf(edit.selectedRow.value)"
                :disabled="editLocked"
                @stage="onAttributeStage"
              />
              <p v-else class="m-auto px-3 text-center text-3xs text-muted-foreground">
                {{ t('structure.shared.attributesEmpty') }}
              </p>
            </div>
          </aside>
        </div>
        <!-- the options form: table-level attributes as a vertical
             form (the attribute panel's row grammar); every value
             stages through the one buffer the plan channel reads -->
        <div v-else-if="activeTab === 'options'" class="flex flex-1 flex-col overflow-auto">
          <StructureOptionsForm
            :values="optionValues"
            :originals="optionOriginals"
            :disabled="editLocked"
            @stage="onOptionStage"
          />
        </div>
        <!-- the indexes tab: the secondary indexes as an editable
             grid — the fields grid's verbs with index words (the
             verb bar's add/remove, the cell menu); PRIMARY is not
             a row here (the fields grid's key marks carry it) -->
        <div v-else-if="activeTab === 'indexes'" class="relative flex min-h-0 flex-1 flex-col">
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
            :data-epoch="edit.indexEpoch.value"
            :width-overrides="indexWidthOverrides"
            @update-width-overrides="indexWidthOverrides = $event"
            @cell-action="onIndexAction"
            @paste="onIndexGridPaste"
          />
        </div>
        <!-- the foreign keys tab: the constraint aggregates as an
             editable grid — the index grid's verbs with foreign key
             words; the reference popover opens from the cell's
             action entry -->
        <div v-else-if="activeTab === 'foreignKeys'" class="relative flex min-h-0 flex-1 flex-col">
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
            :data-epoch="edit.fkEpoch.value"
            :width-overrides="fkWidthOverrides"
            @update-width-overrides="fkWidthOverrides = $event"
            @cell-action="onFkAction"
            @paste="onFkGridPaste"
          />
        </div>
        <!-- the checks tab: the check constraints as an editable
             grid — the foreign keys grid's verbs with check words;
             the condition cell edits as plain text (no popover) -->
        <div v-else-if="activeTab === 'checks'" class="relative flex min-h-0 flex-1 flex-col">
          <Grid
            ref="checkGridEl"
            :instance="checkGrid"
            :columns="checkColumns"
            :rows="checkRows"
            :cell-editor="checkCellEditor"
            :header-labels="checkHeaderLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="checkChangedCells"
            :deleted-rows="checkDeletedRows"
            :data-epoch="edit.checkEpoch.value"
            :width-overrides="checkWidthOverrides"
            @update-width-overrides="checkWidthOverrides = $event"
            @paste="onCheckGridPaste"
          />
        </div>
        <!-- the triggers tab: the triggers as an editable grid — the
             checks grid's verbs with trigger words; every cell edits
             as plain text (the body is opaque, no popover) -->
        <div v-else-if="activeTab === 'triggers'" class="relative flex min-h-0 flex-1 flex-col">
          <Grid
            ref="triggerGridEl"
            :instance="triggerGrid"
            :columns="triggerColumns"
            :rows="triggerRows"
            :cell-editor="triggerCellEditor"
            :header-labels="triggerHeaderLabels"
            :corner-menu="false"
            :row-numbers="false"
            :header-types="false"
            :header-comments="false"
            :changed-cells="triggerChangedCells"
            :deleted-rows="triggerDeletedRows"
            :data-epoch="edit.triggerEpoch.value"
            :width-overrides="triggerWidthOverrides"
            @update-width-overrides="triggerWidthOverrides = $event"
            @paste="onTriggerGridPaste"
          />
        </div>
      </div>

      <!-- plan bar: the staged DDL's review surface, resident between
           the grid and the verb bar — open whatever the draft holds
           (an empty draft reads a blank card), a resize eats the
           grid's space, never the buttons' -->
      <StructurePlanPanel
        :sql="previewSql"
        :planning="edit.planning.value"
        :error="planErrorMessage"
      />

      <!-- the write verb bar: the row verbs and the commit group at
           the grid's foot (the data tab's verb bar — one grammar); the
           row verbs use the active grid's words, the undo
           stack follows it, the staged count sits beside the commit
           group. The undo verb covers the form tab too — its edits
           ride the fields ledger's undo domain. -->
      <UiVerbBar :contract="editContract" :undoable="true">
        <template v-if="onGridTab" #row-verbs>
          <UiButton
            v-if="activeTab === 'fields'"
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
            v-else-if="activeTab === 'indexes'"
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
            v-else-if="activeTab === 'foreignKeys'"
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
            v-else-if="activeTab === 'checks'"
            variant="ghost"
            size="sm"
            class="h-6"
            :disabled="editLocked"
            @click="onAddCheck"
          >
            <Plus class="size-3" />
            {{ t('structure.addCheck') }}
          </UiButton>
          <UiButton
            v-else
            variant="ghost"
            size="sm"
            class="h-6"
            :disabled="editLocked"
            @click="onAddTrigger"
          >
            <Plus class="size-3" />
            {{ t('structure.addTrigger') }}
          </UiButton>
          <UiButton
            v-if="activeTab === 'fields'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedFieldRows"
            @click="deleteSelectedFieldRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeField') }}
          </UiButton>
          <UiButton
            v-else-if="activeTab === 'indexes'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedIndexRows"
            @click="deleteSelectedIndexRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeIndex') }}
          </UiButton>
          <UiButton
            v-else-if="activeTab === 'foreignKeys'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedFkRows"
            @click="deleteSelectedFkRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeForeignKey') }}
          </UiButton>
          <UiButton
            v-else-if="activeTab === 'checks'"
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedCheckRows"
            @click="deleteSelectedCheckRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeCheck') }}
          </UiButton>
          <UiButton
            v-else
            variant="ghost"
            size="sm"
            class="h-6"
            :title="t('edit.deleteSelected')"
            :disabled="editLocked || !hasSelectedTriggerRows"
            @click="deleteSelectedTriggerRows"
          >
            <Trash2 class="size-3" />
            {{ t('structure.menu.removeTrigger') }}
          </UiButton>
        </template>
        <template #counts>
          <span
            v-if="edit.dirtyCount.value > 0"
            class="ml-1.5 font-mono text-2xs font-medium text-foreground"
          >
            {{ t('structure.changes', { count: edit.dirtyCount.value }) }}
          </span>
          <!-- the data-loss warn beside the commit verbs: the server's
               own grading, not a promise the loss happens — the query
               history's failure tone (icon + word), warning, not error:
               the run has not failed, it needs a second thought -->
          <span
            v-if="edit.planHasDrop.value"
            class="ml-1.5 flex items-center gap-0.5 text-2xs font-medium text-warning-text"
          >
            <TriangleAlert class="size-2.5" />
            {{ t('structure.dataLossWarn') }}
          </span>
        </template>
        <template v-if="onGridTab" #append>
          <!-- The value editor's persistent button: the data tab's
               verb, the same spot past the commit group. The button
               reads the panel's state (accent while open) and the
               press toggles it. Grid tabs only — the form tab has no
               focused cell to mirror. -->
          <div class="h-4 w-px shrink-0 bg-border" />
          <UiButton
            variant="ghost"
            size="sm"
            class="h-6"
            :class="workspace.valueEditorOpen ? 'bg-accent text-foreground' : ''"
            :disabled="editLocked"
            @click="workspace.pressValueEditor()"
          >
            <SquarePen class="size-3" />
            {{ t('workspace.valueTab') }}
          </UiButton>
        </template>
      </UiVerbBar>

      <!-- readout footer: the last apply outcome, persistent until the
           next attempt — the plan's review surface reads in the bar,
           the run's result reads here -->
      <UiReadoutBar resident :entries="readoutEntries" />
    </div>

    <!-- the editor's own cell verbs: clipboard, the row-level undo,
         and the row's move verbs (add above, remove, move) -->
    <DraftCellMenu :entries="fieldsMenuItems" :scope="fieldsMenuScope" :stale="fieldsMenuStale" @close="fieldsMenuScope = null" />

    <!-- the index grid's cell verbs: the shared actions with index
         words -->
    <DraftCellMenu :entries="indexMenuItems" :scope="indexMenuScope" :stale="indexMenuStale" @close="indexMenuScope = null" />

    <!-- the foreign keys grid's cell verbs: the shared actions with
         foreign key words -->
    <DraftCellMenu :entries="fkMenuItems" :scope="fkMenuScope" :stale="fkMenuStale" @close="fkMenuScope = null" />

    <!-- the checks grid's cell verbs: the shared actions with check
         words -->
    <DraftCellMenu :entries="checkMenuItems" :scope="checkMenuScope" :stale="checkMenuStale" @close="checkMenuScope = null" />

    <!-- the triggers grid's cell verbs: the shared actions with
         trigger words -->
    <DraftCellMenu
      :entries="triggerMenuItems"
      :scope="triggerMenuScope"
      :stale="triggerMenuStale"
      @close="triggerMenuScope = null"
    />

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

    <!-- the data-loss confirm: up until answered (a stray backdrop
         press must not run DDL), Esc cancels; the plan bar above
         already shows every statement's SQL. The proceed verb reads
         as the ordinary apply it is — the danger lives in the body's
         words, not in a red button -->
    <UiDialog
      v-if="confirmLoss"
      :title="t('structure.dataLossTitle')"
      :dismissable="false"
      @close="confirmLoss = false"
    >
      <p class="flex items-start gap-2 text-sm text-muted-foreground">
        <TriangleAlert class="mt-0.5 size-4 shrink-0 text-warning-text" />
        {{ t('structure.dataLossBody') }}
      </p>
      <div class="mt-4 flex justify-end gap-2">
        <UiButton variant="ghost" size="sm" @click="confirmLoss = false">
          {{ t('structure.dataLossCancel') }}
        </UiButton>
        <UiButton variant="primary" size="sm" @click="void applyDraft()">
          {{ t('structure.dataLossProceed') }}
        </UiButton>
      </div>
    </UiDialog>

    <!-- apply failure: transient announcement; the reload keeps the
         grid on what actually took effect -->
    <UiToast v-if="applyToast" :message="applyOutcome.text" @close="applyToast = false" />
  </div>
</template>
