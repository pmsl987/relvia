import { describe, expect, it } from 'vitest'
import { columnOffsets, rangeBounds, visibleColumnRange } from './columnSizing'

// The window math behind column virtualization: render cost must stay
// bound to the viewport slice regardless of total column count.
describe('visibleColumnRange', () => {
  const offsets = columnOffsets([100, 100, 200, 100, 100, 100]) // edges 0,100,200,400,500,600,700

  it('prefix sums accumulate to the total width', () => {
    expect(columnOffsets([100, 200])).toEqual([0, 100, 300])
    expect(columnOffsets([])).toEqual([0])
  })

  it('starts at the first column with overscan clamped at the left edge', () => {
    expect(visibleColumnRange(offsets, 0, 150, 2)).toEqual({ start: 0, end: 4 })
  })

  it('tracks a mid-scroll viewport', () => {
    // viewport [250, 550) overlaps columns 2 (200–400), 3, 4
    expect(visibleColumnRange(offsets, 250, 300, 0)).toEqual({ start: 2, end: 5 })
  })

  it('clamps at the right edge when scrolled past the end', () => {
    expect(visibleColumnRange(offsets, 10_000, 300, 2)).toEqual({ start: 4, end: 6 })
  })

  it('returns an empty window for no columns', () => {
    expect(visibleColumnRange([0], 0, 300, 2)).toEqual({ start: 0, end: 0 })
  })
})

// The selection rectangle must stay exact across virtualization and
// hidden columns — both are invisible to the rendered window.
describe('rangeBounds', () => {
  it('spans the range with fixed-height rows', () => {
    // three shown columns of 100; rows 2..4 → top 56, height 84
    expect(rangeBounds({ r1: 2, r2: 4, c1: 0, c2: 2 }, [0, 1, 2], columnOffsets([100, 100, 100]), [100, 100, 100]))
      .toEqual({ left: 0, top: 56, width: 300, height: 84 })
  })

  it('spans hidden columns inside the range, not around them', () => {
    // data column 1 is hidden: layout slots hold indexes 0 and 2
    expect(rangeBounds({ r1: 0, r2: 0, c1: 0, c2: 2 }, [0, 2], columnOffsets([100, 100]), [100, 100]))
      .toEqual({ left: 0, top: 0, width: 200, height: 28 })
  })

  it('picks the sub-rectangle when the range covers part of the columns', () => {
    expect(rangeBounds({ r1: 0, r2: 1, c1: 1, c2: 1 }, [0, 1, 2], columnOffsets([100, 100, 100]), [100, 100, 100]))
      .toEqual({ left: 100, top: 0, width: 100, height: 56 })
  })

  it('returns null when every column of the range is hidden', () => {
    expect(rangeBounds({ r1: 0, r2: 0, c1: 1, c2: 1 }, [0, 2], columnOffsets([100, 100]), [100, 100])).toBeNull()
  })
})
