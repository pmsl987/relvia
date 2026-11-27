<script setup lang="ts">
/**
 * The staged-insert editor: a real second grid (the same DataTable)
 * over the tab's insert buffer. Editing stages exactly like the data
 * grid — typing is the staging event, one Apply covers everything —
 * so the muscle memory carries over whole. This component owns what
 * is insert-specific: the row verbs (grow with the temporal seed,
 * remove), the multi-row TSV paste, and the constraint guidance the
 * header carries (required marks). The host owns the buffer and the
 * panel's open/collapse state.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleOff, Copy, GripHorizontal, Plus, Trash2 } from 'lucide-vue-next'
import DataTable from '@/components/data/DataTable.vue'
import { applyOrder, pinnedFirst, ROW_HEIGHT } from '@/components/data/columnSizing'
import { createDraftChannel, type IdentityRowRef } from '@/components/data/draft-grid/channel'
import { useDraftPaste } from '@/components/data/draft-grid/paste'
import DraftCellMenu from '@/components/data/draft-grid/DraftCellMenu.vue'
import { useDraftMenu, type MenuIO, type MenuItem } from '@/components/data/draft-grid/menu'
import { useDraftClear, useDraftFill, useDraftRowDelete } from '@/components/data/draft-grid/verbs'
import type { ColumnMeta } from '@/api/metadata'
import type { ResultColumn } from '@/api/query'
import { insertSeed, stageInsertText } from '@/lib/insertColumn'
import { mysqlDateKind } from '@/lib/dateInput'
import type { useTableEdit } from './useTableEdit'

const { t } = useI18n()

const props = defineProps<{
  /** The tab's edit buffer — inserts live in it with the cell edits
   *  and deletes; apply is the host's verb. */
  edit: ReturnType<typeof useTableEdit>
  /** The same projection the main grid renders (identical set ⇒
   *  shareable geometry). */
  columns: ResultColumn[]
  /** Table-column metadata: required/default facts and the seed
   *  rules; may be empty when the load failed. */
  columnsMeta: ColumnMeta[]
  columnOrder: string[] | null
  hiddenColumns: string[]
  pinnedColumns: string[]
  columnComments: Record<string, string>
  widthOverrides: Record<string, number>
}>()

const emit = defineEmits<{
  updateWidthOverrides: [widths: Record<string, number>]
  /** The grip strip started a drag — the host owns the editor's
   *  height. */
  resizeBegin: [event: PointerEvent]
  /** A header drag reordered the columns — the shared order is the
   *  host's; the editor rides along in lockstep. */
  reorder: [name: string, before: string | null]
  /** The focused cell's projection for the preview dock, tagged with
   *  the insert origin — the value is the staged buffer cell, and
   *  dock-side edits route back into this buffer. */
  cellFocus: [
    cell: {
      row: number
      column: string
      type: string
      value: unknown
      editable?: boolean
      origin: 'insert'
    } | null,
  ]
}>()

const gridEl = ref<InstanceType<typeof DataTable> | null>(null)

// The date/time in-cell editor rides column types (the host owns the
// dialect mapping; the grid parses, it never inspects types).
const dateCellEditor = (column: { type: string }) => mysqlDateKind(column.type)

defineExpose({
  /** The inner grid's scrolling viewport — the host mirrors its
   *  scrollLeft with the main grid's (one shared geometry above and
   *  below, one column window). */
  viewport: computed(() => gridEl.value?.viewport ?? null),
  /** The inner grid's focused cell — the host scopes selection-scoped
   *  verbs by which grid the user is working in. */
  focusedCell: computed(() => gridEl.value?.focusedCell ?? null),
})

// --- per-row remove: a narrow column floating over the grid's left
// edge (the eye lands there), following the grid's vertical scroll.
// It borrows the leftmost pinned cell's padding strip — 16px that is
// almost always blank. ---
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

// --- projections for the second grid ---------------------------------

/** The buffer's rows as the grid eats them: values projected onto the
 *  column array (undefined = untouched cell; a staged explicit NULL
 *  renders as the grid's NULL, like data). */
const rows = computed(() =>
  props.edit.inserts.value.map((row) =>
    props.columns.map((column) =>
      row.values.has(column.name) ? row.values.get(column.name) ?? null : undefined,
    ),
  ),
)

/** Every typed cell carries the unsaved marker, like staged edits in
 *  the data grid (keys are "insertRow,columnIndex"). */
const changedCells = computed(() => {
  const changed = new Set<string>()
  const indexByName = new Map(props.columns.map((column, index) => [column.name, index]))
  props.edit.inserts.value.forEach((row, rowIndex) => {
    for (const name of row.values.keys()) {
      const index = indexByName.get(name)
      if (index !== undefined) changed.add(`${rowIndex},${index}`)
    }
  })
  return changed
})

const requiredColumns = computed(() =>
  props.columnsMeta.filter((column) => column.insert_required).map((column) => column.name),
)

// --- row verbs ---------------------------------------------------------

/** Grow one row with the temporal seed; an in-flight apply returns ''. */
function growRow(): string {
  const seed = insertSeed(props.columnsMeta)
  return props.edit.addInsert(seed.length > 0 ? seed : undefined)
}

/** The handle's own press: capture the pointer here (the release then
 *  arrives even outside the window — a stray cursor lock is the bug
 *  this prevents), then hand the drag to the host's height logic. */
function onHandleDown(event: PointerEvent): void {
  if (event.target instanceof HTMLElement) event.target.setPointerCapture(event.pointerId)
  emit('resizeBegin', event)
}

/** Remove rows by index, highest first — each removal shifts the
 *  rows below it, so an ascending list would resolve its later
 *  indices against the already-shrinking array. */
function removeRows(indices: number[]): void {
  for (const index of [...indices].sort((a, b) => b - a)) {
    const row = props.edit.inserts.value[index]
    if (row) props.edit.removeInsert(row.id)
  }
}

// --- cell wiring -------------------------------------------------------

/** The empty-text rule (shared with dock-side edits of insert cells)
 *  lives in insertColumn — one rule, every staging surface. */
function stageTyped(id: string, column: string, text: string): void {
  stageInsertText(props.edit, props.columns, id, column, text)
}

/** The inner grid's focus projection, tagged for the preview dock: the
 *  value it emits is already the staged-buffer projection this grid
 *  renders (undefined = untouched, null = staged NULL). */
function onCellFocus(
  cell: { row: number; column: string; type: string; value: unknown; editable?: boolean } | null,
): void {
  emit('cellFocus', cell ? { ...cell, origin: 'insert' } : null)
}

function onCellEdit(payload: { row: number; column: string; text: string }): void {
  const id = props.edit.inserts.value[payload.row]?.id
  if (id) stageTyped(id, payload.column, payload.text)
}

const insertChannel = createDraftChannel()

const insertRowRef = (rowIndex: number): IdentityRowRef<string> | null => {
  const id = props.edit.inserts.value[rowIndex]?.id
  return id ? { kind: 'identity', rowId: id } : null
}

const insertColumnName = (column: number): string | null =>
  displayColumns.value.find((entry) => entry.index === column)?.column.name ?? null

/** A committed edit that began on a spanning selection: the value
 *  lands in every selected insert cell, staged like typing it. */
const runInsertFill = useDraftFill(
  () => ({
    resolveRow: insertRowRef,
    fieldAt: insertColumnName,
    stage: (row, _rowIndex, field, text) => stageTyped(row.rowId, field, text),
  }),
  insertChannel,
)

const runInsertRowDelete = useDraftRowDelete(() => ({
  rowIdAt: (rowIndex) => props.edit.inserts.value[rowIndex]?.id ?? null,
  deleteOne: (id) => props.edit.removeInsert(id),
  deletedOf: () => false,
  deleteMany: (ids) => {
    for (const id of ids) props.edit.removeInsert(id)
  },
}))

/** The bare Delete key on a selection: every selected insert cell
 *  clears — the empty-text rule runs per column, same as a committed
 *  empty edit ('' on strings, back to untouched elsewhere). */
const runInsertClear = useDraftClear(
  () => ({
    resolveRow: insertRowRef,
    fieldAt: insertColumnName,
    clearAt: () => '',
    stage: (row, _rowIndex, field, text) => stageTyped(row.rowId, field, text),
  }),
  insertChannel,
)

// --- the insert menu: the editor's own cell verbs ----------------------

const insertMenuIO: MenuIO<string> = {
  rowAt: (rowIndex) => {
    const row = props.edit.inserts.value[rowIndex]
    return row ? { id: row.id, deleted: false, isNew: true } : null
  },
  columnNameAt: insertColumnName,
  fieldOf: (column) => column,
  stagedFieldsOf: () => new Set(),
}

const { scope: menu, open: onCellMenu } = useDraftMenu(insertMenuIO)

/** The editor's own cell verbs; the data grid's filter/jump verbs
 *  have no meaning over rows that do not exist yet. The batch null
 *  rides a spanning selection — the paste-then-prepare flow stages
 *  the key columns NULL in one verb. */
const insertMenuItems: MenuItem<string>[] = [
  {
    verb: 'cellMenu.copy',
    icon: Copy,
    label: () => t('cellMenu.copy'),
    run: (scope) => {
      void navigator.clipboard.writeText(scope.text)
    },
  },
  {
    verb: 'cellMenu.setNull',
    icon: CircleOff,
    visible: (scope) => scope.selectedCells.length <= 1,
    label: () => t('cellMenu.setNull'),
    run: (scope) => props.edit.stageInsertCell(scope.rowId, scope.column, null),
  },
  {
    verb: 'cellMenu.setNulls',
    icon: CircleOff,
    visible: (scope) => scope.selectedCells.length > 1,
    label: (scope) => t('cellMenu.setNulls', { count: scope.selectedCells.length }),
    run: (scope) => {
      for (const cell of scope.selectedCells) {
        const id = props.edit.inserts.value[cell.row]?.id
        if (id) props.edit.stageInsertCell(id, cell.column, null)
      }
    },
  },
  {
    verb: 'edit.removeRow',
    icon: Trash2,
    label: (scope) =>
      scope.removeBatchIds
        ? t('edit.removeRows', { count: scope.removeBatchIds.length })
        : t('edit.removeRow'),
    run: (scope) => {
      if (scope.removeBatchIds) for (const id of scope.removeBatchIds) props.edit.removeInsert(id)
      else props.edit.removeInsert(scope.rowId)
    },
  },
]

// --- paste: the batch entry -------------------------------------------

/** The display order the grid shows (pinned pane leads), with each
 *  column's raw index — a pasted TSV block lands where the eye sees
 *  its columns, and the anchor resolves against this order. */
const displayColumns = computed(() => {
  const ordered = pinnedFirst(
    applyOrder(props.columns, props.columnOrder ?? null),
    new Set(props.hiddenColumns),
    new Set(props.pinnedColumns),
  )
  const indexByName = new Map(props.columns.map((column, index) => [column.name, index]))
  return ordered.map((column) => ({ column, index: indexByName.get(column.name) ?? 0 }))
})

const runInsertPaste = useDraftPaste(
  () => ({
    columnCount: displayColumns.value.length,
    // Rows beyond the buffer grow: one plain insert per overflow line.
    resolveRow: (index) => {
      const existing = props.edit.inserts.value[index]?.id
      if (existing) return { kind: 'identity', rowId: existing }
      const grown = props.edit.addInsert()
      return grown === '' ? null : { kind: 'identity', rowId: grown }
    },
    textFieldAt: (slot) => displayColumns.value[slot]?.column.name ?? null,
    stage: (row, _rowIndex, field, text) => stageTyped(row.rowId, field, text),
  }),
  insertChannel,
  () => {
    const focused = gridEl.value?.focusedCell ?? null
    const anchorColumn = focused?.column ?? gridEl.value?.selectedColumn ?? 0
    return {
      row: focused?.row ?? 0,
      slot: Math.max(
        0,
        displayColumns.value.findIndex((column) => column.index === anchorColumn),
      ),
    }
  },
)

/** A paste with structure (tab or newline) writes cell by cell from
 *  the focused cell as the block's top-left — the Excel/Navicat
 *  model, what the hands already know: rows beyond the buffer grow,
 *  columns beyond the display clamp. A plain single value stays with
 *  the input's native paste. */
function onPaste(event: ClipboardEvent): void {
  if (props.edit.applying.value) return
  // The paste replaced the focused cell, but that cell's edit session
  // is still holding its old draft — it would both hide the pasted
  // value and clobber it on blur. The draft is dead text now: abort.
  if (runInsertPaste(event).handled) gridEl.value?.cancelEdit()
}
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col" @paste.stop="onPaste">
    <!-- the grip strip: a thin drag handle for the host's height
         resize. The grid below keeps its own header (field names
         where the rows are) and the pair's only visible scrollbar —
         the main grid's bar ghosts away (same lane, no thumb) and
         this one scrolls both through lockstep. -->
    <div
      class="flex h-3 shrink-0 cursor-row-resize items-center justify-center border-b border-dashed border-border/60"
      @pointerdown="onHandleDown"
    >
      <GripHorizontal class="size-2.5 text-muted-foreground/40" />
    </div>
    <DataTable
      ref="gridEl"
      :columns="columns"
      :rows="rows"
      :cell-editor="dateCellEditor"
      :column-order="columnOrder"
      :hidden-columns="hiddenColumns"
      :pinned-columns="pinnedColumns"
      :column-comments="columnComments"
      :width-overrides="widthOverrides"
      :required-columns="requiredColumns"
      :changed-cells="changedCells"
      :row-wash="'border-l-2 border-l-primary/30'"
      :editable="!edit.applying.value"
      :bottom-pad="ROW_HEIGHT"
      @update-width-overrides="emit('updateWidthOverrides', $event)"
      @reorder="(name, before) => emit('reorder', name, before)"
      @cell-edit="onCellEdit"
      @selection-fill="runInsertFill"
      @selection-clear="runInsertClear"
      @row-delete="runInsertRowDelete"
      @cell-menu="onCellMenu"
      @cell-focus="onCellFocus"
    />
    <!-- the left edge strip: one remove per row, the grow verb riding
         the tail — the edge is the row-verbs strip. The outer box is
         a fixed clip window over the grid's viewport area (below the
         grip strip and the header; rows must not paint past the
         editor onto the verb bar), the inner column translates with
         the grid's vertical scroll. Pointer events pass through to
         the grid except on the buttons. -->
    <div
      class="pointer-events-none absolute bottom-0 left-0 top-0 z-30 w-6 overflow-hidden border-r border-border"
      :style="{ marginTop: `calc(0.75rem + ${gridEl?.headerHeight ?? '1.75rem'})` }"
    >
      <div class="flex flex-col bg-card" :style="{ transform: `translateY(${-rowScrollTop}px)` }">
        <div
          v-for="(row, index) in edit.inserts.value"
          :key="row.id"
          class="flex items-center justify-center"
          :style="{ height: ROW_HEIGHT + 'px' }"
        >
          <button
            class="pointer-events-auto flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
            :title="t('edit.removeRow')"
            @click="removeRows([index])"
          >
            <Trash2 class="size-2.5" />
          </button>
        </div>
        <div class="flex items-center justify-center" :style="{ height: ROW_HEIGHT + 'px' }">
          <button
            class="pointer-events-auto rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
            :title="t('edit.addRow')"
            @click="growRow"
          >
            <Plus class="size-2.5" />
          </button>
        </div>
      </div>
    </div>

    <!-- the editor's own cell verbs; the data grid's filter/jump verbs
         have no meaning over rows that do not exist yet -->
    <DraftCellMenu :items="insertMenuItems" :scope="menu" @close="menu = null" />
  </div>
</template>
