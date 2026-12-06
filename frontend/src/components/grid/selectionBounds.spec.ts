import { describe, expect, it } from 'vitest'
import { cellSet, cellSetAdd, type CellSet } from './cellSelection'
import { rectangleSelectionBounds, walkSelectionBounds } from './selectionBounds'

/** The anchor-extent rectangle materialized the way the interaction
 *  machine builds it — the reference the endpoint shortcut must
 *  agree with. */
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

describe('rectangle shortcut vs the set walk', () => {
  const order = [0, 1, 2, 3, 4]
  const slotOfData = new Map(order.map((index, slot) => [index, slot]))
  const rows = 4

  it('agrees with the walk across rectangles, ranges and occlusion', () => {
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
        const slotJoins = (slot: number) => slotVisible(slot) && slotIn(slot)
        for (let anchorColumn = 0; anchorColumn < order.length; anchorColumn++) {
          for (let extentColumn = 0; extentColumn < order.length; extentColumn++) {
            for (const [anchorRow, extentRow] of [
              [0, 3],
              [2, 1],
              [3, 3],
            ]) {
              const anchor = { row: anchorRow, column: anchorColumn }
              const extent = { row: extentRow, column: extentColumn }
              if (anchorRow === extentRow && anchorColumn === extentColumn) continue
              const cells = rectangleCells(anchor, extent, order, slotVisible)
              const fast = rectangleSelectionBounds(anchor, extent, slotOfData, slotJoins)
              const walk = walkSelectionBounds(cells, new Set(), rows, slotOfData, slotIn)
              // The shortcut is allowed to decline (it never sees the
              // set); when it answers, the answer is the walk's.
              if (fast !== null) expect(fast).toEqual(walk)
            }
          }
        }
      }
    }
  })

  it('answers a known rectangle from the endpoints', () => {
    // a positive pin: the agreement assertion below is conditional on
    // the shortcut answering at all, so a silently always-null
    // shortcut must fail here first
    expect(
      rectangleSelectionBounds({ row: 1, column: 4 }, { row: 3, column: 0 }, slotOfData, (slot) => slot >= 2),
    ).toEqual({ rows: [1, 3], slots: [2, 4] })
  })

  it('declines when an endpoint column has no slot', () => {
    const partial = new Map([
      [0, 0],
      [1, 1],
    ])
    expect(
      rectangleSelectionBounds({ row: 0, column: 2 }, { row: 2, column: 0 }, partial, () => true),
    ).toBeNull()
  })

  it('declines when no slot of the span joins the range', () => {
    expect(
      rectangleSelectionBounds({ row: 0, column: 0 }, { row: 2, column: 1 }, slotOfData, () => false),
    ).toBeNull()
    // the walk over the matching (empty) set agrees
    expect(
      walkSelectionBounds(rectangleCells({ row: 0, column: 0 }, { row: 2, column: 1 }, order, () => false), new Set(), rows, slotOfData, () => true),
    ).toBeNull()
  })
})
