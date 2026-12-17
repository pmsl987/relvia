import { describe, expect, it } from 'vitest'
import {
  applyOrder,
  columnOffsets,
  insertionSlot,
  pinnedFirst,
  reconcileOrder,
  scrolledColumnRange,
  visibleColumnRange,
} from './columnSizing'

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

  it('assigns a point on a shared edge to the next column and excludes the trailing edge', () => {
    const columnAt = (x: number) => visibleColumnRange(offsets, x, 0, 0).start
    expect(columnAt(399.5)).toBe(2)
    expect(columnAt(400)).toBe(3)
    expect(columnAt(700)).toBe(offsets.length - 1)
  })

  it('returns an empty window for no columns', () => {
    expect(visibleColumnRange([0], 0, 300, 2)).toEqual({ start: 0, end: 0 })
  })
})

// Pin semantics: a pin pulls its column into the pane without
// disturbing the others' order.
describe('pinnedFirst', () => {
  const cols = ['a', 'b', 'c', 'd'].map((name) => ({ name }))
  const set = (names: string[]) => new Set(names)

  it('pulls pinned columns to the front, keeping table order inside the pane', () => {
    const names = pinnedFirst(cols, set([]), set(['c', 'a'])).map((c) => c.name)
    expect(names).toEqual(['a', 'c', 'b', 'd'])
  })

  it('hides win over pins — a hidden pinned column leaves entirely', () => {
    const names = pinnedFirst(cols, set(['a']), set(['a', 'b'])).map((c) => c.name)
    expect(names).toEqual(['b', 'c', 'd'])
  })

  it('ignores pin names the table no longer carries', () => {
    const names = pinnedFirst(cols, set([]), set(['gone', 'd'])).map((c) => c.name)
    expect(names).toEqual(['d', 'a', 'b', 'c'])
  })
})

// The scrolled window under a frozen prefix: the pane is opaque, so
// content behind it stays out of the render set.
describe('scrolledColumnRange', () => {
  const offsets = columnOffsets([100, 100, 200, 100, 100, 100]) // edges 0,100,200,400,500,600,700

  it('matches the plain window when nothing is frozen', () => {
    expect(scrolledColumnRange(offsets, 250, 300, 0, 0)).toEqual(
      visibleColumnRange(offsets, 250, 300, 0),
    )
  })

  it('skips the slots the pane occludes', () => {
    // pane = 100; unscrolled the range is [100, 400) → columns 1,2
    expect(scrolledColumnRange(offsets, 0, 300, 1, 0)).toEqual({ start: 1, end: 3 })
  })

  it('keeps a column straddling the pane edge — the pane clips it, the window must not drop it', () => {
    // range [250, 450): column 2 (200–400) pokes past the pane edge at
    // 250; column 1 (100–200) is fully occluded and dropped
    expect(scrolledColumnRange(offsets, 150, 300, 1, 0)).toEqual({ start: 2, end: 4 })
  })

  it('never returns frozen slots, whatever the overscan reaches', () => {
    expect(scrolledColumnRange(offsets, 0, 300, 1, 3).start).toBe(1)
  })

  it('returns an empty window when the pane contains the viewport', () => {
    expect(scrolledColumnRange(offsets, 0, 150, 2, 0)).toEqual({ start: 2, end: 2 })
  })
})

// The user's arranged column order: a name permutation the pins then
// partition. Stays honest against a metadata turn (reconcileOrder).
describe('applyOrder', () => {
  const cols = ['a', 'b', 'c', 'd'].map((name) => ({ name }))

  it('null order is the identity — the same reference', () => {
    expect(applyOrder(cols, null)).toBe(cols)
  })

  it('reorders by names and appends columns the order never saw', () => {
    expect(applyOrder(cols, ['c', 'a']).map((c) => c.name)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('ignores stale names the table no longer carries', () => {
    expect(applyOrder(cols, ['gone', 'd', 'b']).map((c) => c.name)).toEqual(['d', 'b', 'a', 'c'])
  })
})

describe('reconcileOrder', () => {
  it('null stays null — table order needs no bookkeeping', () => {
    expect(reconcileOrder(null, [{ name: 'a' }])).toBeNull()
  })

  it('drops names the table lost and appends new columns in table order', () => {
    const order = ['c', 'gone', 'a']
    const cols = ['a', 'c', 'd'].map((name) => ({ name }))
    expect(reconcileOrder(order, cols)).toEqual(['c', 'a', 'd'])
  })
})

// A header drop's target slot: the first midpoint the pointer crossed
// within the dragged column's own region (pane or scrolled range).
describe('insertionSlot', () => {
  // widths 100/200/300 → edges 0, 100, 300, 600; midpoints 50, 200, 450
  const offsets = columnOffsets([100, 200, 300])

  it('lands before the slot whose midpoint the pointer crossed', () => {
    expect(insertionSlot(offsets, 10, 0, 3)).toBe(0)
    expect(insertionSlot(offsets, 199, 0, 3)).toBe(1)
    expect(insertionSlot(offsets, 320, 0, 3)).toBe(2)
  })

  it('past the last midpoint the region ends — the tail drop', () => {
    expect(insertionSlot(offsets, 999, 0, 3)).toBe(3)
  })

  it('never leaves its region: pane drags stop at the pane edge', () => {
    // region [0, 1): the pointer far right still returns the pane's end
    expect(insertionSlot(offsets, 999, 0, 1)).toBe(1)
  })
})
