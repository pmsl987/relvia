/** The draft grid's cell menu: the mechanism owns the scope snapshot
 *  (the anchor cell, the row identity, the selection's delete/restore
 *  buckets, the staged-cell revert targets) and the dispatch; the face
 *  declares the items — verb key, icon, label, visibility, disabled,
 *  and the verb body. Item order is render order. A menu verb runs
 *  against the snapshot taken at open time, after the menu closes. */

import { ref, type Ref } from 'vue'
import type { Component } from 'vue'
import type { SelectionScope } from '@/components/data/useCellInteraction'

export interface MenuCellTarget {
  rowId: number
  field: string
}

export interface MenuScope {
  x: number
  y: number
  rowIndex: number
  column: string
  text: string
  rowId: number
  rowDeleted: boolean
  /** Draft row ids under a spanning selection, split by state — the
   *  batch verbs ride each bucket; null keeps the single-row verbs. */
  removeBatchIds: number[] | null
  restoreBatchIds: number[] | null
  /** The focused cell's field staged away from live; null keeps the
   *  single revert off the menu. */
  unstageCell: MenuCellTarget | null
  /** Every selected cell's staged-away field — the batch revert. */
  unstageCellBatch: MenuCellTarget[] | null
}

export interface MenuItem {
  /** The verb's vocabulary key — doubles as the render key and the
   *  label's i18n base. */
  verb: string
  icon: Component
  label: (scope: MenuScope) => string
  visible?: (scope: MenuScope) => boolean
  disabled?: (scope: MenuScope) => boolean
  run: (scope: MenuScope) => void
}

export interface MenuIO {
  /** The staging gate — a locked surface keeps the menu from opening. */
  locked: () => boolean
  rowAt: (rowIndex: number) => { id: number; deleted: boolean; isNew: boolean } | null
  /** The selection's cells carry column slots; the anchor carries the
   *  column's name — the mechanism exchanges the slot once at entry. */
  columnNameAt: (slot: number) => string | null
  /** The column's draft field; null = the column carries no field
   *  (read-only marks and toggles). */
  fieldOf: (column: string) => string | null
  /** The row's fields currently staged away from their live values. */
  stagedFieldsOf: (rowId: number) => Set<string>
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

export function useDraftMenu(
  io: MenuIO,
): { scope: Ref<MenuScope | null>; open: (payload: MenuOpenPayload) => void } {
  const scope = ref<MenuScope | null>(null)

  function open(payload: MenuOpenPayload): void {
    if (io.locked()) return
    const row = io.rowAt(payload.row)
    if (!row) return
    const selectedRows =
      payload.selection && payload.selection.rows.length > 1 ? payload.selection.rows : null
    let removeBatchIds: number[] | null = null
    let restoreBatchIds: number[] | null = null
    if (selectedRows) {
      const toDelete: number[] = []
      const toRestore: number[] = []
      for (const rowIndex of selectedRows) {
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
    const unstageCell: MenuCellTarget | null = (() => {
      const field = io.fieldOf(payload.column)
      if (!field || selectedRows || row.deleted || row.isNew) return null
      return io.stagedFieldsOf(row.id).has(field) ? { rowId: row.id, field } : null
    })()
    const unstageCellBatch: MenuCellTarget[] = []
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
      removeBatchIds,
      restoreBatchIds,
      unstageCell,
      unstageCellBatch: unstageCellBatch.length > 0 ? unstageCellBatch : null,
    }
  }

  return { scope, open }
}
