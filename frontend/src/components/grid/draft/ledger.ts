/** The staged-state ledger: each user gesture appends one action, and
 *  the grid's draft view is the actions applied over its current
 *  snapshot. Pure types plus the reducer — zero DOM, zero Vue. Grids
 *  own eligibility and the merged values (a cell op's `after` is the
 *  grid-merged value); the reducer knows none of the term lists. */

import type { RowRef } from './refs'

/** One user gesture — one action on the log. Its ops replay in order. */
export interface DraftAction<R extends RowRef = RowRef> {
  ops: DraftOp<R>[]
}

export type DraftOp<R extends RowRef = RowRef> =
  /** A field write on the addressed row (null = an explicit NULL). */
  | { kind: 'cell'; row: R; field: string; after: unknown }
  /** A current row takes the staged-delete flag; a brand-new row (an
   *  empty origin) leaves the view outright. */
  | { kind: 'rowDelete'; row: R }
  | { kind: 'rowRestore'; row: R }
  /** A brand-new row joins at the tail; its position comes from a
   *  following rowMove when the gesture names one. */
  | { kind: 'rowAdd'; row: R; entity: unknown }
  /** The row moves to `to` (clamped to the view's length). */
  | { kind: 'rowMove'; row: R; to: number }
  /** A surface-level field beside the rows (the table comment); not
   *  row-domain — the grid reads the log beside the fold. */
  | { kind: 'tableComment'; after: string }
  /** A table option beside the rows (engine, charset, …); same
   *  beside-the-fold reading as the comment, one field per op. */
  | { kind: 'tableOption'; field: TableOptionField; after: string }

/** The table options the options form stages, beside the rows. */
export type TableOptionField = 'engine' | 'charset' | 'collation' | 'rowFormat' | 'autoIncrement'

/** The row-domain ops — the log's two domains split: the surface
 *  fields (comment, options) carry no row, everything else does. */
export function isRowOp<R extends RowRef>(op: DraftOp<R>): op is Extract<DraftOp<R>, { row: R }> {
  return op.kind !== 'tableComment' && op.kind !== 'tableOption'
}

/** The draft row's shared identity: the stable id, the current origin (null
 *  = born in this draft), the staged-delete flag. */
export interface DraftRowIdentity {
  id: number | string
  origin: string | null
  deleted?: boolean
}

function refIndexOf(rows: Array<{ id: number | string }>, ref: RowRef): number {
  if (ref.kind === 'identity') return rows.findIndex((row) => row.id === ref.rowId)
  return ref.index
}

/** The full replay: rows clone off the snapshot, ops apply in order.
 *  A cell write on a deleted row stages nothing; ops addressing a row
 *  the view no longer holds no-op. The snapshot and the log stay
 *  untouched. */
export function fold<E extends DraftRowIdentity>(
  base: readonly E[],
  actions: readonly DraftAction[],
): E[] {
  const rows: E[] = base.map((row) => ({ ...row }))
  for (const action of actions) {
    for (const op of action.ops) {
      if (op.kind === 'cell') {
        const index = refIndexOf(rows, op.row)
        const row = rows[index]
        if (!row || row.deleted) continue
        ;(row as unknown as Record<string, unknown>)[op.field] = op.after
      } else if (op.kind === 'rowDelete') {
        const index = refIndexOf(rows, op.row)
        const row = rows[index]
        if (!row || row.deleted) continue
        if (row.origin === null) rows.splice(index, 1)
        else row.deleted = true
      } else if (op.kind === 'rowRestore') {
        const index = refIndexOf(rows, op.row)
        const row = rows[index]
        if (row) row.deleted = false
      } else if (op.kind === 'rowAdd') {
        rows.push({ ...(op.entity as E) })
      } else if (op.kind === 'rowMove') {
        const index = refIndexOf(rows, op.row)
        if (index < 0 || index >= rows.length) continue
        const to = Math.max(0, Math.min(op.to, rows.length - 1))
        if (to === index) continue
        const [row] = rows.splice(index, 1)
        rows.splice(to, 0, row as E)
      }
      // tableComment and tableOption: not row-domain — the host reads
      // the log beside the fold
    }
  }
  return rows
}
