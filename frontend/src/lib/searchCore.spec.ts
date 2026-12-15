import { describe, expect, it } from 'vitest'
import { highlightRegExp, nameParts, patternRegExp } from './searchCore'

describe('patternRegExp', () => {
  it('requires segments in order and wildcards the ends', () => {
    // 'b a' must not match 'ab' — 'a' precedes 'b' there
    expect(patternRegExp('b a')!.test('ab')).toBe(false)
    expect(patternRegExp('b a')!.test('ba')).toBe(true)
    expect(patternRegExp('b a')!.test('bob apple')).toBe(true)
    // the three separators read the same
    expect(patternRegExp('b%a')!.source).toBe(patternRegExp('b*a')!.source)
  })

  it("keeps SQL's underscore literal so snake_case stays searchable", () => {
    expect(patternRegExp('user_id')!.test('user_id')).toBe(true)
    expect(patternRegExp('user_id')!.test('userXid')).toBe(false)
  })

  it('returns null for an empty query — no filter', () => {
    expect(patternRegExp('')).toBeNull()
    expect(patternRegExp('  ')).toBeNull()
  })
})

describe('nameParts', () => {
  it('flags each segment match in order with the between-text kept', () => {
    const parts = nameParts('order_items_2024', highlightRegExp('order 2024'))
    expect(parts).toEqual([
      { text: 'order', hit: true },
      { text: '_items_', hit: false },
      { text: '2024', hit: true },
    ])
  })

  it('returns the name whole without a pattern or on a miss', () => {
    expect(nameParts('orders', null)).toEqual([{ text: 'orders', hit: false }])
    expect(nameParts('orders', highlightRegExp('zzz'))).toEqual([{ text: 'orders', hit: false }])
  })
})
