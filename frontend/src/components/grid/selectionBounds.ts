/** The selection's box geometry as pure functions: the bounding
 *  row/slot range of the selected cells, walked from the materialized
 *  set — the set is the only source of truth (the eye gate reads the
 *  scroll of its own moment, so the endpoints cannot be re-derived
 *  later against a moved boundary). */

import type { CellSet } from './cellSelection'

export interface SelectionBounds {
  rows: [number, number]
  slots: [number, number]
}

/** The bounds of the selected cells inside a slot range: every cell
 *  whose slot passes slotIn contributes; a pick widens to full
 *  columns when no cells joined; requireRectangle drops the bounds
 *  when the joining cells do not fill their own bounding rectangle
 *  (a split selection a box cannot follow). */
export function walkSelectionBounds(
  cells: CellSet,
  picks: ReadonlySet<number>,
  rowCount: number,
  slotOfData: ReadonlyMap<number, number>,
  slotIn: (slot: number) => boolean,
  requireRectangle = true,
): SelectionBounds | null {
  let r1 = Infinity
  let r2 = -Infinity
  let s1 = Infinity
  let s2 = -1
  let count = 0
  for (const [row, columns] of cells) {
    for (const column of columns) {
      const slot = slotOfData.get(column)
      if (slot === undefined || !slotIn(slot)) continue
      r1 = Math.min(r1, row)
      r2 = Math.max(r2, row)
      s1 = Math.min(s1, slot)
      s2 = Math.max(s2, slot)
      count++
    }
  }
  if (count === 0 && picks.size > 0 && rowCount > 0) {
    for (const pick of picks) {
      const slot = slotOfData.get(pick)
      if (slot === undefined || !slotIn(slot)) continue
      r1 = 0
      r2 = rowCount - 1
      s1 = Math.min(s1, slot)
      s2 = Math.max(s2, slot)
      count += rowCount
    }
  }
  if (count === 0) return null
  if (requireRectangle && count !== (r2 - r1 + 1) * (s2 - s1 + 1)) return null
  return { rows: [r1, r2], slots: [s1, s2] }
}
