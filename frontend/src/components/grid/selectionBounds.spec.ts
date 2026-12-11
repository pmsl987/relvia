import { describe, expect, it } from 'vitest'
import { cellSet, cellSetAdd, type CellSet } from './cellSelection'
import { walkSelectionBounds } from './selectionBounds'

/** The anchor-extent rectangle materialized the way the interaction
 *  machine builds it — the eye gate already applied, the set is the
 *  only thing the walk reads. */
function rectangleCells(
  anchor: { row: number; column: number },
  extent: { row: number; column: number },
  order: number[],
  slotVisible: (slot: number) => boolean,
): CellSet {
  const cells = cellSet()
  if (anchor.row === extent.row && anchor.column === extent.column) return cells
  const from = Math.min(order.indexOf(anchor.column), order.indexOf(extent.column))
  const to = Math.max(order.indexOf(anchor.column), order.indexOf(extent.column))
  for (let row = Math.min(anchor.row, extent.row); row <= Math.max(anchor.row, extent.row); row++) {
    for (let slot = from; slot <= to; slot++) {
      if (slotVisible(slot)) cellSetAdd(cells, row, order[slot])
    }
  }
  return cells
}

describe('the set walk', () => {
  const order = [0, 1, 2, 3, 4]
  const slotOfData = new Map(order.map((index, slot) => [index, slot]))
  const rows = 4

  it('answers the set’s bounding rectangle in every projection', () => {
    const visibilities: Array<[name: string, slotVisible: (slot: number) => boolean]> = [
      ['all visible', () => true],
      ['slots 1-2 occluded', (slot) => slot !== 1 && slot !== 2],
    ]
    const groups: Array<[name: string, slotIn: (slot: number) => boolean]> = [
      ['scrolled range', (slot) => slot >= 2],
      ['pane range', (slot) => slot < 2],
      ['every slot', () => true],
    ]
    for (const [, slotVisible] of visibilities) {
      for (const [, slotIn] of groups) {
        for (let anchorColumn = 0; anchorColumn < order.length; anchorColumn++) {
          for (let extentColumn = 0; extentColumn < order.length; extentColumn++) {
            for (const [anchorRow, extentRow] of [
              [0, 3],
              [2, 1],
              [3, 3],
            ]) {
              if (anchorRow === extentRow && anchorColumn === extentColumn) continue
              const anchor = { row: anchorRow, column: order[anchorColumn] }
              const extent = { row: extentRow, column: order[extentColumn] }
              const cells = rectangleCells(anchor, extent, order, slotVisible)
              const walk = walkSelectionBounds(cells, new Set(), rows, slotOfData, slotIn)
              // The expected bounds over the slots the projection joins —
              // a holed span is no box (the walk declines it, exactly the
              // requireRectangle guard's verdict).
              const joined: number[] = []
              for (
                let slot = Math.min(anchorColumn, extentColumn);
                slot <= Math.max(anchorColumn, extentColumn);
                slot++
              ) {
                if (slotVisible(slot) && slotIn(slot)) joined.push(slot)
              }
              const contiguous = joined.length > 0 && joined[joined.length - 1] - joined[0] + 1 === joined.length
              if (!contiguous) {
                expect(walk).toBeNull()
              } else {
                expect(walk).toEqual({
                  rows: [Math.min(anchorRow, extentRow), Math.max(anchorRow, extentRow)],
                  slots: [joined[0], joined[joined.length - 1]],
                })
              }
            }
          }
        }
      }
    }
  })

  it('declines when the joined cells do not fill their bounding box', () => {
    // Slot 2 occluded between two joined slots: the eye set carries a
    // hole across the every-slot projection — a box cannot follow it.
    const cells = cellSet()
    for (let row = 0; row <= 1; row++) {
      cellSetAdd(cells, row, 1)
      cellSetAdd(cells, row, 3)
    }
    expect(walkSelectionBounds(cells, new Set(), rows, slotOfData, () => true)).toBeNull()
    // The scrolled projection sees one contiguous run — a box it owns.
    expect(walkSelectionBounds(cells, new Set(), rows, slotOfData, (slot) => slot >= 2)).toEqual({
      rows: [0, 1],
      slots: [3, 3],
    })
  })

  it('widens a column pick to full columns when no cells joined', () => {
    expect(
      walkSelectionBounds(cellSet(), new Set([1, 3]), rows, slotOfData, (slot) => slot >= 2),
    ).toEqual({ rows: [0, rows - 1], slots: [3, 3] })
  })

  it('answers nothing for an empty set without picks', () => {
    expect(walkSelectionBounds(cellSet(), new Set(), rows, slotOfData, () => true)).toBeNull()
  })
})
