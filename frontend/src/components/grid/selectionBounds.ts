/** The selection's box geometry as pure functions: the bounding
 *  row/slot range of the selected cells within a slot range, walked
 *  from the set, or taken from the standing rectangle's endpoints
 *  when the set is exactly that rectangle. */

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

/** The bounds of the anchor-extent rectangle taken from the
 *  endpoints, without walking the set. Valid only when the set is
 *  exactly that rectangle (an empty accumulated base and no picks —
 *  the interaction machine's pureRectangle projection): the slot
 *  span narrows from each end until a slot passes slotJoins (the
 *  set-membership and range filters combined), the row span is the
 *  endpoints' own. A missing slot mapping, no surviving slot, or a
 *  non-joining slot inside the span (a hole — the set is not the
 *  full rectangle, the walk's rectangle guard owns that verdict)
 *  returns null — the caller falls back to the walk. */
export function rectangleSelectionBounds(
  anchor: { row: number; column: number },
  extent: { row: number; column: number },
  slotOfData: ReadonlyMap<number, number>,
  slotJoins: (slot: number) => boolean,
): SelectionBounds | null {
  const anchorSlot = slotOfData.get(anchor.column)
  const extentSlot = slotOfData.get(extent.column)
  if (anchorSlot === undefined || extentSlot === undefined) return null
  let from = Math.min(anchorSlot, extentSlot)
  let to = Math.max(anchorSlot, extentSlot)
  while (from <= to && !slotJoins(from)) from++
  if (from > to) return null
  while (to > from && !slotJoins(to)) to--
  for (let slot = from; slot <= to; slot++) {
    if (!slotJoins(slot)) return null
  }
  return {
    rows: [Math.min(anchor.row, extent.row), Math.max(anchor.row, extent.row)],
    slots: [from, to],
  }
}
