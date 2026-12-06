/** The draft grid's cell menu: the mechanism owns the scope snapshot
 *  (the anchor cell, its raw value, the row identity, the selection's
 *  cells, its delete/restore buckets, the staged-cell revert targets)
 *  and the dispatch; the host declares the entries — verb key, icon,
 *  label, visibility, disabled, and the verb body. Entry order is
 *  render order; dividers break the run. A verb runs against the
 *  snapshot taken at open time, after the menu closes. */

import { shallowRef, type Ref } from 'vue'
import type { Component } from 'vue'
import type { CellMenuPayload, SelectionScope } from '../contract'

export interface MenuCellTarget<Id = number> {
  rowId: Id
  field: string
}

export interface MenuScope<Id = number> {
  x: number
  y: number
  rowIndex: number
  column: string
  /** The clicked cell's raw value — the projection (text) renders it;
   *  value-first verbs (a relation jump's filter) read the original. */
  value: unknown
  text: string
  rowId: Id
  rowDeleted: boolean
  /** The spanning selection's rows; null keeps the single-row verbs. */
  selectedRows: number[] | null
  /** The spanning selection's cells, named (the scope carries names). */
  selectedCells: SelectionScope['cells']
  /** Draft row ids under a spanning selection, split by state — the
   *  batch verbs act on each bucket; null keeps the single-row verbs. */
  removeBatchIds: Id[] | null
  restoreBatchIds: Id[] | null
  /** The focused cell's field staged away from the current value; null
   *  keeps the single revert off the menu. */
  unstageCell: MenuCellTarget<Id> | null
  /** Every selected cell's staged-away field — the batch revert. */
  unstageCellBatch: MenuCellTarget<Id>[] | null
}

/** A leaf entry: one verb with its body. */
export interface MenuItem<Id = number> {
  /** The verb's term-list key — doubles as the render key and the
   *  label's i18n base. */
  verb: string
  icon: Component
  label: (scope: MenuScope<Id>) => string
  visible?: (scope: MenuScope<Id>) => boolean
  disabled?: (scope: MenuScope<Id>) => boolean
  run: (scope: MenuScope<Id>) => void
  /** The right-aligned tail note (a count, a planned marker). */
  note?: (scope: MenuScope<Id>) => string
  /** The dimmed entry style (a planned placeholder). */
  muted?: boolean
  /** Monospace label (a target's qualified name). */
  mono?: boolean
}

/** A submenu entry: its children derive at render time. */
export interface MenuGroup<Id = number> {
  verb: string
  icon: Component
  label: (scope: MenuScope<Id>) => string
  visible?: (scope: MenuScope<Id>) => boolean
  /** The right-aligned tail note (a count). */
  note?: (scope: MenuScope<Id>) => string
  children: (scope: MenuScope<Id>) => MenuItem<Id>[]
}

/** A separator between runs of items. */
export interface MenuDivider<Id = number> {
  /** The render key. */
  verb: string
  divider: true
  visible?: (scope: MenuScope<Id>) => boolean
}

export type MenuEntry<Id = number> = MenuItem<Id> | MenuGroup<Id> | MenuDivider<Id>

export interface MenuIO<Id = number> {
  /** The staging gate — a locked surface keeps the menu from opening.
   *  Absent on planes without a lock. */
  locked?: () => boolean
  rowAt: (rowIndex: number) => { id: Id; deleted: boolean; isNew?: boolean } | null
  /** The revert capability — the column's draft field plus the row's
   *  fields currently staged away from their current values. Absent: the
   *  revert entries never appear (the grid stages no diff to revert). */
  revert?: {
    fieldOf: (column: string) => string | null
    stagedFieldsOf: (rowId: Id) => Set<string>
  }
}

export function useDraftMenu<Id = number>(
  io: MenuIO<Id>,
): { scope: Ref<MenuScope<Id> | null>; open: (payload: CellMenuPayload) => void } {
  // A snapshot replaced whole — shallow keeps the generic id type.
  const scope = shallowRef<MenuScope<Id> | null>(null)

  function open(payload: CellMenuPayload): void {
    if (io.locked?.()) return
    const row = io.rowAt(payload.row)
    if (!row) return
    // The selection's rows as listed; the delete/restore buckets and
    // the single-revert suppression apply to spanning selections only
    // (more than one row) — a one-row selection keeps the single-row
    // verbs (the insert grid's remove takes the listed rows as-is).
    const selectedRows =
      payload.selection && payload.selection.rows.length > 0 ? payload.selection.rows : null
    const spanningRows =
      payload.selection && payload.selection.rows.length > 1 ? payload.selection.rows : null
    const selectedCells = payload.selection?.cells ?? []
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
    // that field is currently staged away from its current value (new
    // rows have no current value to return to; the row revert is their
    // undo).
    const unstageCell: MenuCellTarget<Id> | null = (() => {
      const revert = io.revert
      if (!revert) return null
      const field = revert.fieldOf(payload.column)
      if (!field || spanningRows || row.deleted || row.isNew) return null
      return revert.stagedFieldsOf(row.id).has(field) ? { rowId: row.id, field } : null
    })()
    const unstageCellBatch: MenuCellTarget<Id>[] = []
    if (io.revert && payload.selection && payload.selection.cells.length > 0) {
      for (const cell of payload.selection.cells) {
        const field = io.revert.fieldOf(cell.column)
        const scoped = io.rowAt(cell.row)
        if (!field || !scoped || scoped.isNew) continue
        if (io.revert.stagedFieldsOf(scoped.id).has(field)) unstageCellBatch.push({ rowId: scoped.id, field })
      }
    }
    scope.value = {
      x: payload.x,
      y: payload.y,
      rowIndex: payload.row,
      column: payload.column,
      value: payload.value,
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
