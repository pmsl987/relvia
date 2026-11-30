/** The insert block's display-row addressing. The block rides after
 *  the live page rows; its rows resolve by insert id, never by page
 *  coordinate. These are the seam's only rules — every display-row
 *  consumer routes through them, no second comparison against the
 *  live row count. */

import { identityRowAt, type CoordinateRowRef, type IdentityRowRef } from '@/components/grid/draft/refs'

export interface InsertBlockRow {
  id: string
}

/** The insert row rendering at a display index, if one does. */
export function insertBlockRowAt(
  inserts: readonly InsertBlockRow[],
  liveRowCount: number,
  displayIndex: number,
): IdentityRowRef<string> | null {
  if (displayIndex < liveRowCount) return null
  return identityRowAt(inserts, displayIndex - liveRowCount)
}

/** The paste's row resolver over the block: a display index past the
 *  block's end grows one row per overflow line (the grow callback
 *  returns the fresh id, or '' while an apply owns the buffer). */
export function insertBlockPasteRow(
  inserts: readonly InsertBlockRow[],
  liveRowCount: number,
  displayIndex: number,
  grow: () => string,
): IdentityRowRef<string> | null {
  if (displayIndex < liveRowCount) return null
  const existing = inserts[displayIndex - liveRowCount]
  if (existing) return { kind: 'identity', rowId: existing.id }
  const grown = grow()
  return grown === '' ? null : { kind: 'identity', rowId: grown }
}

/** A row batch split by kind: live rows keep their page coordinates,
 *  insert rows their ids. */
export function partitionRowRefs(
  refs: readonly (CoordinateRowRef | IdentityRowRef<string>)[],
): { liveRows: number[]; insertIds: string[] } {
  const liveRows: number[] = []
  const insertIds: string[] = []
  for (const ref of refs) {
    if (ref.kind === 'coordinate') liveRows.push(ref.index)
    else insertIds.push(ref.rowId)
  }
  return { liveRows, insertIds }
}
