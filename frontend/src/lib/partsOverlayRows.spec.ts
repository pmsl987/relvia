import { describe, expect, it } from 'vitest'

import { PART_ROW_HEIGHT, reorderTargetSlot } from './partsOverlayRows'

describe('reorderTargetSlot', () => {
  it('moves one slot per row height of travel', () => {
    expect(reorderTargetSlot(100, 100 + PART_ROW_HEIGHT, 1, 5)).toBe(2)
    expect(reorderTargetSlot(100, 100 - PART_ROW_HEIGHT, 1, 5)).toBe(0)
  })

  it('rounds fractional travel to the nearest slot', () => {
    expect(reorderTargetSlot(100, 100 + PART_ROW_HEIGHT * 0.6, 1, 5)).toBe(2)
    expect(reorderTargetSlot(100, 100 + PART_ROW_HEIGHT * 0.4, 1, 5)).toBe(1)
  })

  it('clamps to the current range on both ends', () => {
    expect(reorderTargetSlot(100, 100 - PART_ROW_HEIGHT * 10, 1, 3)).toBe(0)
    expect(reorderTargetSlot(100, 100 + PART_ROW_HEIGHT * 10, 1, 3)).toBe(2)
  })

  it('keeps the start slot inside a single-row list', () => {
    expect(reorderTargetSlot(100, 100 + PART_ROW_HEIGHT * 3, 0, 1)).toBe(0)
  })
})
