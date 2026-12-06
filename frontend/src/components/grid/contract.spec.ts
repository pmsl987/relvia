import { describe, expect, it } from 'vitest'
import { resolveRowTone, type RowTone } from './contract'

describe('the row tone priority', () => {
  const facts = (overrides: Partial<Parameters<typeof resolveRowTone>[1]> = {}) => ({
    deleted: undefined,
    moved: undefined,
    focusedRow: -1,
    hoveredRow: -1,
    ...overrides,
  })

  it('deleted outranks moved, focused, and hovered', () => {
    const tone = resolveRowTone(1, facts({
      deleted: new Set([1]),
      moved: new Set([1]),
      focusedRow: 1,
      hoveredRow: 1,
    }))
    expect(tone).toBe<RowTone>('row-deleted')
  })

  it('moved outranks focused and hovered', () => {
    const tone = resolveRowTone(1, facts({ moved: new Set([1]), focusedRow: 1, hoveredRow: 1 }))
    expect(tone).toBe<RowTone>('row-moved')
  })

  it('focused outranks hovered', () => {
    const tone = resolveRowTone(1, facts({ focusedRow: 1, hoveredRow: 1 }))
    expect(tone).toBe<RowTone>('row-focused')
  })

  it('hovered alone is the hover stripe', () => {
    const tone = resolveRowTone(1, facts({ hoveredRow: 1 }))
    expect(tone).toBe<RowTone>('row-hovered')
  })

  it('no fact touches the row — null (the zebra fallback paints)', () => {
    expect(resolveRowTone(1, facts())).toBeNull()
  })
})
