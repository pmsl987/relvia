import { describe, expect, it } from 'vitest'

import { parseTransformY, seatInView, seatMoves, slideFromOffset } from './rowMotion'

describe('seatMoves', () => {
  it('maps each moved row to its pre-move index and skips seated rows', () => {
    // A B C D E → D A B C E (D jumps to the front, the rest yield one seat)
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
    // viewport shows rows 0..9 (scrollTop 0, height 280): row 10 rides the
    // grace band, row 11 does not; negative seats do not exist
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
    // the row covered 10px of a 28px step when the next swap lands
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
