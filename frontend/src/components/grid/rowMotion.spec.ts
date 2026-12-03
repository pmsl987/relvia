import { describe, expect, it } from 'vitest'

import { parseTransformY, seatInView, seatMoves, seatTargetAt, slideFromOffset } from './rowMotion'

describe('seatTargetAt', () => {
  const ROW = 28

  it('lands the pointer on the row band it rides', () => {
    // pointer 3.2 rows below the viewport's top edge
    expect(seatTargetAt(3 * ROW + 5, 0, 0, 100, ROW)).toBe(3)
  })

  it('adds the scroll offset — a scrolled viewport keeps the content math', () => {
    // pointer at the viewport's very top, two rows scrolled past
    expect(seatTargetAt(4, 0, 2 * ROW, 100, ROW)).toBe(2)
  })

  it('drops a boundary pointer into the lower band', () => {
    expect(seatTargetAt(ROW, 0, 0, 100, ROW)).toBe(1)
  })

  it('clamps a pointer past either end to the row set', () => {
    expect(seatTargetAt(-40, 0, 0, 5, ROW)).toBe(0)
    expect(seatTargetAt(99 * ROW, 0, 0, 5, ROW)).toBe(4)
  })

  it('returns zero for an empty row set', () => {
    expect(seatTargetAt(50, 0, 0, 0, ROW)).toBe(0)
  })
})

describe('seatMoves', () => {
  it('maps each moved row to its pre-move index and skips seated rows', () => {
    // A B C D E → D A B C E (D jumps to the front, the rest each shift one slot)
    const moves = seatMoves(['a', 'b', 'c', 'd', 'e'], ['d', 'a', 'b', 'c', 'e'])
    expect(moves).toEqual(
      new Map([
        [0, 3],
        [1, 0],
        [2, 1],
        [3, 2],
      ]),
    )
  })

  it('returns nothing when the order did not change', () => {
    expect(seatMoves(['a', 'b'], ['a', 'b'])).toEqual(new Map())
  })

  it('returns nothing on a length change — replacement is not motion', () => {
    expect(seatMoves(['a', 'b'], ['b', 'c', 'a'])).toEqual(new Map())
  })
})

describe('seatInView', () => {
  const ROW = 28

  it('accepts seats inside the viewport and one row of grace at each edge', () => {
    // viewport shows rows 0..9 (scrollTop 0, height 280): row 10 is inside
    // the grace band, row 11 is not; row slots are never negative
    expect(seatInView(10, 0, 280, ROW)).toBe(true)
    expect(seatInView(11, 0, 280, ROW)).toBe(false)
    expect(seatInView(0, 0, 280, ROW)).toBe(true)
  })

  it('accepts the row above scrollTop through the grace band only', () => {
    // scrolled one row down: row 0 is fully out but within grace
    expect(seatInView(0, 28, 280, ROW)).toBe(true)
    // scrolled three rows: row 0 is beyond grace
    expect(seatInView(0, 84, 280, ROW)).toBe(false)
  })
})

describe('slideFromOffset', () => {
  it('is the pre-move seat distance', () => {
    expect(slideFromOffset(5, 3, 0, 28)).toBe(56)
    expect(slideFromOffset(2, 4, 0, 28)).toBe(-56)
  })

  it('carries a mid-flight residual so swap chains stay continuous', () => {
    // the row had covered 10px of a 28px step when the next swap begins
    expect(slideFromOffset(4, 3, 10, 28)).toBe(38)
  })
})

describe('parseTransformY', () => {
  it('reads the f member of a matrix and treats none as zero', () => {
    expect(parseTransformY('matrix(1, 0, 0, 1, 0, 14)')).toBe(14)
    expect(parseTransformY('none')).toBe(0)
    expect(parseTransformY('')).toBe(0)
  })
})
