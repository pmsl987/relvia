/** The insert block's display-row addressing. The block sits after
 *  the current page rows; its rows resolve by insert id, never by page
 *  coordinate. These are the seam's only rules — every display-row
 *  consumer routes through them, no second comparison against the
 *  current row count. */

import { identityRowAt, type CoordinateRowRef, type IdentityRowRef } from '@/components/grid/draft/refs'

export interface InsertBlockRow {
  id: string
}

/** The insert row rendering at a display index, if one does. */
export function insertBlockRowAt(
  inserts: readonly InsertBlockRow[],
  currentRowCount: number,
  displayIndex: number,
): IdentityRowRef<string> | null {
  if (displayIndex < currentRowCount) return null
  return identityRowAt(inserts, displayIndex - currentRowCount)
}

/** The paste's row resolver over the block: a display index past the
 *  block's end grows one row per overflow line (the grow callback
 *  returns the fresh id, or '' while an apply owns the buffer). */
export function insertBlockPasteRow(
  inserts: readonly InsertBlockRow[],
  currentRowCount: number,
  displayIndex: number,
  grow: () => string,
): IdentityRowRef<string> | null {
  if (displayIndex < currentRowCount) return null
  const existing = inserts[displayIndex - currentRowCount]
  if (existing) return { kind: 'identity', rowId: existing.id }
  const grown = grow()
  return grown === '' ? null : { kind: 'identity', rowId: grown }
}

/** A row batch split by kind: current rows keep their page coordinates,
 *  insert rows their ids. */
export function partitionRowRefs(
  refs: readonly (CoordinateRowRef | IdentityRowRef<string>)[],
): { currentRows: number[]; insertIds: string[] } {
  const currentRows: number[] = []
  const insertIds: string[] = []
  for (const ref of refs) {
    if (ref.kind === 'coordinate') currentRows.push(ref.index)
    else insertIds.push(ref.rowId)
  }
  return { currentRows, insertIds }
}
