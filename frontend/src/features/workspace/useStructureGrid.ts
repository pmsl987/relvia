/**
 * One structure tab's grid assembly and session: the ledger session
 * (the edit composable's per-tab instance) serves as the buffer; this
 * assembles the grid instance over it — the row projection, the
 * staged-delete marks, the changed-cell marks, the selection and the
 * epoch wiring, the action bundle (fill / clear / paste), the
 * row-delete verb, and the add verb's reveal. The tab keeps its own
 * projections and events (the fields tab's type compose and key
 * marks, the overlays' summons); the factory stops at the assembly —
 * the grid differences stay with the tabs.
 */

import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import type { Component } from 'vue'
import Grid from '@/components/grid/Grid.vue'
import { identityRowAt, type IdentityRowRef } from '@/components/grid/draft/refs'
import { useGridActions, useGridInstance } from '@/components/grid/controller'
import type { GridEngineSurface, GridInstanceProps } from '@/components/grid/controller'
import { useDraftRowDelete, type ClearPayload, type FillPayload, type RowDeletePayload, type SelectionIO } from '@/components/grid/draft/verbs'
import type { MenuScope } from '@/components/grid/draft/menu'
import { cellSet, cellSetAdd, type CellSet } from '@/components/grid/cellSelection'
import type { GridColumn } from '@/components/grid/contract'
import type { CellEditorFn } from '@/components/grid/interaction/cellEditor'
import type { CellInteractionEvents } from '@/components/grid/interaction/useCellInteraction'
import type { StructureRowIdentity } from './useDraftLedger'
import type { DraftLedger } from './useDraftLedger'

/** The events the assembly owns — the tab passes everything else. */
type TabEvents = Omit<
  Partial<CellInteractionEvents>,
  'cellEdit' | 'rowDelete' | 'selectionFill' | 'selectionClear'
>

export interface StructureGridIO<Row extends StructureRowIdentity> {
  ledger: DraftLedger<Row>
  /** An outside-owned engine ref (the tab's template binding); absent
   *  the session owns one. */
  gridEl?: Ref<InstanceType<typeof Grid> | null>
  columns: GridColumn[]
  /** The draft row's cell values, slot-aligned to columns. */
  rowsOf: (row: Row) => unknown[]
  /** The changed-cell marks: per draft row its changed slots, 'all'
   *  for a brand-new row (nothing of it is on the server yet). */
  changedSlotsOf?: (row: Row, rowIndex: number) => number[] | 'all'
  /** The whole marks set supplied by the tab (the fields grid's type
   *  marks and the mid-drag empty set). Overrides the derivation. */
  changedCells?: () => CellSet
  /** The grid's editor mapping (the tab's combobox/checkbox cells). */
  editor?: CellEditorFn
  cellIcon?: (column: GridColumn, value: unknown) => { icon: Component; class: string } | null
  headerLabels: ComputedRef<Record<string, string>>
  /** The narrow columns' fixed widths (local map, not persisted). */
  widthOverrides?: Record<string, number>
  /** The grip verb's standing mark (the fields grid's moved rows). */
  movedRows?: () => Set<number>
  /** Paste growth: lines past the draft's end append a new row each
   *  (the indexes / foreign keys grids); absent clamps to the rows. */
  pasteAdd?: () => Row
  /** The header→field whitelist the text verbs walk. */
  textColumns: Partial<Record<string, string>>
  /** The Delete verb's staged value per column. */
  clearText?: Partial<Record<string, string>>
  /** The load/error availability (the machine's editable prop; the
   *  busy window merges in at the controller). */
  editable: () => boolean
  /** The running-apply window (merged into the staging gate). */
  busy: () => boolean
  /** The staging verbs' gate (a locked surface or a running apply). */
  editLocked: () => boolean
  /** The tab's own handlers (focus, toggle, menu). */
  events?: TabEvents
  /** The cell's staging verb (rowId-addressed) — the edits, the
   *  walks, the paste, and the menu's clipboard stage route here. */
  stageCell: (rowId: number, column: string, text: string) => void
}

export function useStructureGrid<Row extends StructureRowIdentity>(io: StructureGridIO<Row>) {
  const gridEl = io.gridEl ?? ref<InstanceType<typeof Grid> | null>(null)

  const rows = computed(() => io.ledger.rows.value.map(io.rowsOf))

  /** Rows staged for delete, by grid row index — the data grid's
   *  dimmed staged-delete paint (reversible until the apply). */
  const deletedRows = computed(
    () =>
      new Set(
        io.ledger.rows.value
          .map((row, index) => (row.deleted ? index : -1))
          .filter((index) => index >= 0),
      ),
  )

  /** The unsaved mark on edited cells; a tab-supplied set wins (the
   *  fields grid's type marks and mid-drag empty set). */
  const changedCells = computed((): CellSet => {
    if (io.changedCells) return io.changedCells()
    const changed = cellSet()
    if (!io.changedSlotsOf) return changed
    io.ledger.rows.value.forEach((row, rowIndex) => {
      const slots = io.changedSlotsOf!(row, rowIndex)
      if (slots === 'all') {
        for (let column = 0; column < io.columns.length; column++) cellSetAdd(changed, rowIndex, column)
        return
      }
      for (const column of slots) cellSetAdd(changed, rowIndex, column)
    })
    return changed
  })

  const widthOverrides = ref<Record<string, number>>(io.widthOverrides ?? {})

  /** The staging verbs' shared gate — the instance's combined
   *  editable projection (a locked surface or a running apply drops
   *  them). */
  const stageGate = computed(() => gridInstance.view.editable)

  // --- the cell verbs ---------------------------------------------------

  const onCellEdit = (payload: { row: number; column: string; text: string }): void => {
    if (!stageGate.value) return
    const row = io.ledger.rows.value[payload.row]
    if (!row) return
    io.ledger.selectedRowId.value = row.id
    io.stageCell(row.id, payload.column, payload.text)
  }

  /** Ctrl/Cmd+Delete and the menu's delete share this — the keyboard
   *  batch-stages a spanning selection; on a single row it toggles
   *  (the data grid's mind: the second press undoes). */
  const runRowDelete = useDraftRowDelete(() => ({
    rowIdAt: (rowIndex) => identityRowAt(io.ledger.rows.value, rowIndex)?.rowId ?? null,
    deleteOne: (id) => io.ledger.deleteRows([id]),
    restoreOne: (id) => io.ledger.restoreRows([id]),
    deletedOf: (id) => io.ledger.rows.value.find((row) => row.id === id)?.deleted === true,
    deleteMany: (ids) => io.ledger.deleteRows(ids),
  }))

  const onRowDelete = (payload: RowDeletePayload): void => {
    if (!stageGate.value) return
    runRowDelete(payload)
  }

  // --- the walks: fill, clear, paste --------------------------------------

  const walkIO: SelectionIO<IdentityRowRef<number>> = {
    resolveRow: (rowIndex) => identityRowAt(io.ledger.rows.value, rowIndex),
    fieldAt: (column) => (io.textColumns[column] !== undefined ? column : null),
    stage: (row, _rowIndex, field, text) => io.stageCell(row.rowId, field, text),
  }

  const actions = useGridActions<IdentityRowRef<number>>(
    () => gridEl.value as GridEngineSurface | null,
    () => ({
      walk: walkIO,
      clearAt: (column) => io.clearText?.[column] ?? null,
      paste: {
        columnCount: io.columns.length,
        resolveRow: (index) => {
          const existing = io.ledger.rows.value[index]
          if (existing) return { kind: 'identity', rowId: existing.id }
          const grown = io.pasteAdd?.()
          return grown ? { kind: 'identity', rowId: grown.id } : null
        },
        textFieldAt: (slot) => {
          const column = io.columns[slot]?.name
          return column !== undefined && io.textColumns[column] !== undefined ? column : null
        },
        stage: (row, _rowIndex, field, text) => io.stageCell(row.rowId, field, text),
      },
    }),
  )

  const onSelectionFill = (payload: FillPayload): void => {
    if (!stageGate.value) return
    io.ledger.runGesture(() => actions.onSelectionFill(payload))
  }

  const onSelectionClear = (payload: ClearPayload): void => {
    if (!stageGate.value) return
    io.ledger.runGesture(() => actions.onSelectionClear(payload))
  }

  const onPaste = (event: ClipboardEvent): void => {
    if (!stageGate.value) return
    io.ledger.runGesture(() => actions.onPaste(event))
  }

  /** The cell's text staged from the clipboard (the cell menu's paste
   *  verb's body — one copy for every tab). */
  async function pasteIntoCell(scope: MenuScope): Promise<void> {
    try {
      io.stageCell(scope.rowId, scope.column, await navigator.clipboard.readText())
    } catch {
      // A refused clipboard read stages nothing; the cell keeps its value.
    }
  }

  // --- the row verbs' strip: add with reveal, delete selected --------

  /** The add verb's shared gate; the new tail row reveals into view
   *  (the bar sits fixed, the row may sit outside the visible
   *  viewport). */
  function addWithReveal(add: () => Row): void {
    if (io.editLocked()) return
    const row = add()
    void nextTick(() => {
      const index = io.ledger.rows.value.findIndex((candidate) => candidate.id === row.id)
      if (index >= 0) gridEl.value?.revealRow(index)
    })
  }

  /** The grid's selected rows — the remove verb's targets; an empty
   *  selection falls back to the focused row (the data tab's verb
   *  bar's same mind). */
  const selectedGridRows = computed(() => {
    const grid = gridEl.value
    if (!grid) return []
    const selected = grid.selectedRows ?? []
    if (selected.length === 0 && grid.focusedCell) return [grid.focusedCell.row]
    return [...selected]
  })

  const hasSelectedRows = computed(() => selectedGridRows.value.length > 0)

  function deleteSelected(): void {
    const ids = selectedGridRows.value
      .map((rowIndex) => io.ledger.rows.value[rowIndex]?.id)
      .filter((id): id is number => id !== undefined)
    io.ledger.deleteRows(ids)
  }

  // --- the grid instance ------------------------------------------------
  // The props literal is built whole on every machine read and the
  // machine reads at assembly (its watch sources evaluate
  // immediately) — the block sits below every const the literal names.

  const props = (): GridInstanceProps => ({
    rows: rows.value,
    columns: io.columns,
    editable: io.editable(),
    movedRows: io.movedRows?.(),
    deletedRows: deletedRows.value,
    dataEpoch: io.ledger.epoch.value,
  })

  const gridInstance = useGridInstance({
    engine: () => gridEl.value as GridEngineSurface | null,
    props,
    busy: io.busy,
    events: {
      cellEdit: onCellEdit,
      rowDelete: onRowDelete,
      selectionFill: onSelectionFill,
      selectionClear: onSelectionClear,
      ...io.events,
    },
  })

  return {
    gridEl,
    grid: gridInstance,
    rows,
    deletedRows,
    changedCells,
    widthOverrides,
    stageGate,
    selectedRowId: io.ledger.selectedRowId,
    selectedRow: io.ledger.selectedRow,
    addWithReveal,
    selectedGridRows,
    hasSelectedRows,
    deleteSelected,
    pasteIntoCell,
    onPaste,
  }
}

/** The parts overlays' summon state machine (one per tab): the toggle
 *  summon from the cell's action entry, the suppression window that
 *  recognizes the press that just closed it (the outside-press guard
 *  runs on pointerdown — before this click), and the compose/close
 *  verbs. */
export interface PartsSummonPayload {
  cell: { left: number; top: number; right: number; bottom: number }
  row: number
  column: string
}

export function usePartsSummon(io: {
  /** The summoned cell's column name. */
  column: string
  /** The draft row at the addressed grid index; a deleted row
   *  summons nothing. */
  rowAt: (rowIndex: number) => { id: number; deleted?: boolean } | null | undefined
  /** The cell text the popover opens over. */
  textOf: (rowId: number) => string
  /** A composed text stages into the draft (the plan follows). */
  compose: (rowId: number, text: string) => void
}) {
  const open = ref<{
    rowId: number
    cell: { left: number; top: number; right: number; bottom: number }
    text: string
  } | null>(null)
  let suppressUntil = 0

  function summon(payload: PartsSummonPayload): void {
    if (payload.column !== io.column) return
    if (open.value) {
      open.value = null
      return
    }
    if (performance.now() < suppressUntil) return
    const row = io.rowAt(payload.row)
    if (!row || row.deleted) return
    open.value = { rowId: row.id, cell: payload.cell, text: io.textOf(row.id) }
  }

  function compose(text: string): void {
    if (open.value) io.compose(open.value.rowId, text)
  }

  function close(): void {
    open.value = null
    suppressUntil = performance.now() + 150
  }

  return { open, summon, compose, close }
}
