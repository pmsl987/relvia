import { describe, expect, it } from 'vitest'
import { columnOffsets, visibleColumnRange } from './columnSizing'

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
