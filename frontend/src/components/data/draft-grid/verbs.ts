/** The selection-scoped verbs — fill, clear, row delete — as shared
 *  walkthroughs over the faces' injections. The selection's cells
 *  carry raw column indices; the face's fieldAt/clearAt own the
 *  eligibility (PK exclusion, the clear whitelist, read-only marks).
 *  Guards (a running apply) stay with the host handler. */

import type { SelectionScope } from '@/components/data/useCellInteraction'
import type { CellChange, RowRef } from './channel'
import type { DraftChannel } from './channel'

export interface FillPayload {
  text: string
  selection: SelectionScope
}

export interface ClearPayload {
  selection: SelectionScope
}

export interface RowDeletePayload {
  row: number
  selection: SelectionScope | null
}

export interface SelectionIO<R extends RowRef> {
  /** The column's field for the text verbs; null = the column is
   *  skipped and the rest keeps its alignment. */
  fieldAt: (column: number) => string | null
  resolveRow: (rowIndex: number) => R | null
  stage: (row: R, rowIndex: number, field: string, text: string) => unknown
  /** The one write entry for faces whose per-cell write is a batch
   *  primitive: stage folds only, apply lands the whole walk in one
   *  call. Absent: stage writes each cell itself. */
  apply?: (changes: CellChange<R>[]) => void
}

export interface ClearSelectionIO<R extends RowRef> extends SelectionIO<R> {
  /** The text the clear verb stages on the column; null = the column
   *  has no empty edit state. */
  clearAt: (column: number) => string | null
}

function walkSelection<R extends RowRef>(
  payload: SelectionScope,
  io: SelectionIO<R>,
  textOf: (column: number) => string | null,
  source: string,
  channel: DraftChannel,
): void {
  const changes: CellChange<R>[] = []
  for (const { row, column } of payload.cells) {
    const text = textOf(column)
    const field = text === null ? null : io.fieldAt(column)
    const resolved = field === null ? null : io.resolveRow(row)
    if (text === null || field === null || resolved === null) continue
    changes.push({ row: resolved, field, after: io.stage(resolved, row, field, text) })
  }
  io.apply?.(changes)
  channel.record(changes, source)
}

/** The committed edit's text lands in every selected cell. */
export function useDraftFill<R extends RowRef>(
  io: () => SelectionIO<R>,
  channel: DraftChannel,
): (payload: FillPayload) => void {
  return (payload) => {
    walkSelection(payload.selection, io(), () => payload.text, 'fill', channel)
  }
}

/** The bare Delete on a selection: every selected cell clears to its
 *  column's own empty value. */
export function useDraftClear<R extends RowRef>(
  io: () => ClearSelectionIO<R>,
  channel: DraftChannel,
): (payload: ClearPayload) => void {
  return (payload) => {
    walkSelection(payload.selection, io(), io().clearAt, 'clear', channel)
  }
}

export interface RowDeleteIO<Id = number> {
  rowIdAt: (rowIndex: number) => Id | null
  deleteOne: (id: Id) => void
  /** The single-row toggle's restore branch; absent planes delete
   *  outright (the insert rows have no undo). */
  restoreOne?: (id: Id) => void
  deletedOf: (id: Id) => boolean
  deleteMany: (ids: Id[]) => void
  /** The selection size that batch-deletes; default 2 (a spanning
   *  selection). The insert face batches any listed selection (1). */
  batchMinRows?: number
}

/** Ctrl/Cmd+Delete and the menu entries share this: a selection past
 *  the plane's threshold batch-deletes; a single row toggles where
 *  the plane has an undo. */
export function useDraftRowDelete<Id = number>(
  io: () => RowDeleteIO<Id>,
): (payload: RowDeletePayload) => void {
  return (payload) => {
    const resolved = io()
    const batchMinRows = resolved.batchMinRows ?? 2
    if (payload.selection && payload.selection.rows.length >= batchMinRows) {
      const ids: Id[] = []
      for (const rowIndex of payload.selection.rows) {
        const id = resolved.rowIdAt(rowIndex)
        if (id !== null) ids.push(id)
      }
      resolved.deleteMany(ids)
      return
    }
    const id = resolved.rowIdAt(payload.row)
    if (id === null) return
    if (resolved.restoreOne && resolved.deletedOf(id)) resolved.restoreOne(id)
    else resolved.deleteOne(id)
  }
}
