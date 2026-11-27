/** The draft grid's cell menu: the mechanism owns the scope snapshot
 *  (the anchor cell, the row identity, the selection's cells, its
 *  delete/restore buckets, the staged-cell revert targets) and the
 *  dispatch; the face declares the items — verb key, icon, label,
 *  visibility, disabled, and the verb body. Item order is render
 *  order. A menu verb runs against the snapshot taken at open time,
 *  after the menu closes. */

import { shallowRef, type Ref } from 'vue'
import type { Component } from 'vue'
import type { SelectionScope } from '@/components/data/useCellInteraction'

/** The selection's cells arrive as row + raw column slot; the
 *  mechanism exchanges the slot for the column's name once at entry. */
export interface MenuScopeCell {
  row: number
  column: string
}

export interface MenuCellTarget<Id = number> {
  rowId: Id
  field: string
}

export interface MenuScope<Id = number> {
  x: number
  y: number
  rowIndex: number
  column: string
  text: string
  rowId: Id
  rowDeleted: boolean
  /** The spanning selection's rows; null keeps the single-row verbs. */
  selectedRows: number[] | null
  /** The spanning selection's cells, slots exchanged for names. */
  selectedCells: MenuScopeCell[]
  /** Draft row ids under a spanning selection, split by state — the
   *  batch verbs ride each bucket; null keeps the single-row verbs. */
  removeBatchIds: Id[] | null
  restoreBatchIds: Id[] | null
  /** The focused cell's field staged away from live; null keeps the
   *  single revert off the menu. */
  unstageCell: MenuCellTarget<Id> | null
  /** Every selected cell's staged-away field — the batch revert. */
  unstageCellBatch: MenuCellTarget<Id>[] | null
}

export interface MenuItem<Id = number> {
  /** The verb's vocabulary key — doubles as the render key and the
   *  label's i18n base. */
  verb: string
  icon: Component
  label: (scope: MenuScope<Id>) => string
  visible?: (scope: MenuScope<Id>) => boolean
  disabled?: (scope: MenuScope<Id>) => boolean
  run: (scope: MenuScope<Id>) => void
}

export interface MenuIO<Id = number> {
  /** The staging gate — a locked surface keeps the menu from opening.
   *  Absent on planes without a lock. */
  locked?: () => boolean
  rowAt: (rowIndex: number) => { id: Id; deleted: boolean; isNew: boolean } | null
  columnNameAt: (slot: number) => string | null
  /** The column's draft field; null = the column carries no field
   *  (read-only marks and toggles). */
  fieldOf: (column: string) => string | null
  /** The row's fields currently staged away from their live values. */
  stagedFieldsOf: (rowId: Id) => Set<string>
}

export interface MenuOpenPayload {
  x: number
  y: number
  row: number
  column: string
  value: unknown
  selectionText: string | null
  selection: SelectionScope | null
}

export function useDraftMenu<Id = number>(
  io: MenuIO<Id>,
): { scope: Ref<MenuScope<Id> | null>; open: (payload: MenuOpenPayload) => void } {
  // A snapshot replaced whole — shallow keeps the generic id type.
  const scope = shallowRef<MenuScope<Id> | null>(null)

  function open(payload: MenuOpenPayload): void {
    if (io.locked?.()) return
    const row = io.rowAt(payload.row)
    if (!row) return
    // The selection's rows as listed; the delete/restore buckets and
    // the single-revert suppression ride spanning selections only
    // (more than one row) — a one-row selection keeps the single-row
    // verbs (the insert face's remove rides the listed rows as-is).
    const selectedRows =
      payload.selection && payload.selection.rows.length > 0 ? payload.selection.rows : null
    const spanningRows =
      payload.selection && payload.selection.rows.length > 1 ? payload.selection.rows : null
    const selectedCells: MenuScopeCell[] = []
    if (payload.selection) {
      for (const cell of payload.selection.cells) {
        const column = io.columnNameAt(cell.column)
        if (column !== null) selectedCells.push({ row: cell.row, column })
      }
    }
    let removeBatchIds: Id[] | null = null
    let restoreBatchIds: Id[] | null = null
    if (spanningRows) {
      const toDelete: Id[] = []
      const toRestore: Id[] = []
      for (const rowIndex of spanningRows) {
        const scoped = io.rowAt(rowIndex)
        if (!scoped) continue
        ;(scoped.deleted ? toRestore : toDelete).push(scoped.id)
      }
      removeBatchIds = toDelete.length > 0 ? toDelete : null
      restoreBatchIds = toRestore.length > 0 ? toRestore : null
    }
    // The cell-level revert: the focused cell's field, or every
    // selected cell's field — each included only when the diff says
    // that field is currently staged away from its live value (new
    // rows have no live value to return to; the row revert is their
    // undo).
    const unstageCell: MenuCellTarget<Id> | null = (() => {
      const field = io.fieldOf(payload.column)
      if (!field || spanningRows || row.deleted || row.isNew) return null
      return io.stagedFieldsOf(row.id).has(field) ? { rowId: row.id, field } : null
    })()
    const unstageCellBatch: MenuCellTarget<Id>[] = []
    if (payload.selection && payload.selection.cells.length > 0) {
      for (const cell of payload.selection.cells) {
        const column = io.columnNameAt(cell.column)
        const field = column === null ? null : io.fieldOf(column)
        const scoped = io.rowAt(cell.row)
        if (!field || !scoped || scoped.isNew) continue
        if (io.stagedFieldsOf(scoped.id).has(field)) unstageCellBatch.push({ rowId: scoped.id, field })
      }
    }
    scope.value = {
      x: payload.x,
      y: payload.y,
      rowIndex: payload.row,
      column: payload.column,
      text: payload.selectionText ?? (payload.value === null ? 'NULL' : String(payload.value ?? '')),
      rowId: row.id,
      rowDeleted: row.deleted,
      selectedRows,
      selectedCells,
      removeBatchIds,
      restoreBatchIds,
      unstageCell,
      unstageCellBatch: unstageCellBatch.length > 0 ? unstageCellBatch : null,
    }
  }

  return { scope, open }
}
