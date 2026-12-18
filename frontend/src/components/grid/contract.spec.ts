import { describe, expect, it } from 'vitest'
import {
  DRAG_DEAD_ZONE_PX,
  DRAG_DELAY_MS,
  DRAG_SWIPE_PX,
  dragGate,
  edgeRamp,
} from './contract'

// The press-to-drag gate is one formula for every drag machine (the
// cell rectangle, the gutter span, the header reorder): the table
// pins the dead zone, the wide swipe, and the delay window at their
// exact boundaries — a threshold drift here rewrites the grid's
// click-vs-drag feel everywhere at once.

describe('dragGate', () => {
  it.each([
    ['inside the dead zone, held long enough', 2 * 2, DRAG_DELAY_MS + 500, false],
    ['exactly on the dead-zone edge, held', 4 * 4, DRAG_DELAY_MS + 500, true],
    ['past the dead zone but inside the delay window', 6 * 6, DRAG_DELAY_MS - 1, false],
    ['past the dead zone once the window closes', 6 * 6, DRAG_DELAY_MS, true],
    ['a wide swipe fires immediately, no window', 17 * 17, 0, true],
    ['exactly on the swipe edge fires', 16 * 16, 0, true],
  ] as const)('%s', (_name, distSq, elapsedMs, expected) => {
    expect(dragGate(distSq, elapsedMs)).toBe(expected)
  })

  it('exposes the constants the gate reads (the machines square them)', () => {
    expect(DRAG_DEAD_ZONE_PX).toBe(4)
    expect(DRAG_SWIPE_PX).toBe(16)
    expect(DRAG_DELAY_MS).toBe(120)
  })
})

describe('edgeRamp', () => {
  it('rests at the zone\'s inner edge and runs full speed at the viewport edge', () => {
    expect(edgeRamp(36, 48)).toBe(0)
    expect(edgeRamp(36, 0)).toBe(36)
    expect(edgeRamp(36, 24)).toBeCloseTo(18)
  })

  it('past the viewport edge stays at full speed', () => {
    expect(edgeRamp(36, -10)).toBe(36)
  })
})
