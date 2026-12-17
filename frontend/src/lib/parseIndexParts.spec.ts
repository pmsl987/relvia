import { describe, expect, it } from 'vitest'

import { composeIndexPartsText, parseIndexParts } from '@/lib/parseIndexParts'

describe('parseIndexParts', () => {
  it('parses plain columns, prefixes, and desc marks', () => {
    expect(parseIndexParts('a')).toEqual([{ column: 'a', prefix: undefined, desc: false }])
    expect(parseIndexParts('a, b(10)')).toEqual([
      { column: 'a', prefix: undefined, desc: false },
      { column: 'b', prefix: 10, desc: false },
    ])
    expect(parseIndexParts('b(10) DESC, c')).toEqual([
      { column: 'b', prefix: 10, desc: true },
      { column: 'c', prefix: undefined, desc: false },
    ])
  })

  it('parses functional expressions parenthesized, verbatim', () => {
    expect(parseIndexParts('(`a` + 1)')).toEqual([
      { expression: '`a` + 1', desc: false },
    ])
    expect(parseIndexParts("(LOWER(name), (`a` * 2) DESC, 'x, y')")).toEqual([
      { expression: "LOWER(name), (`a` * 2) DESC, 'x, y'", desc: false },
    ])
  })

  it('keeps a doubled quote inside a quoted span — the shared splitter sentinel', () => {
    // The '' pair is an escaped quote inside the span; a splitter that
    // closes and reopens mid-value swallows the following comma and
    // the second token, and this text stops parsing.
    expect(parseIndexParts("(LEFT('a''b)', 2)), c")).toEqual([
      { expression: "LEFT('a''b)', 2)", desc: false },
      { column: 'c', prefix: undefined, desc: false },
    ])
  })

  it('strips backquotes from a quoted identifier', () => {
    expect(parseIndexParts('`order`')).toEqual([{ column: 'order', prefix: undefined, desc: false }])
  })

  it('rejects junk softly — null, not an error', () => {
    expect(parseIndexParts('a, DROP TABLE x')).toBeNull()
    expect(parseIndexParts('a,,')).toEqual([{ column: 'a', prefix: undefined, desc: false }])
    expect(parseIndexParts('()')).toBeNull()
    expect(parseIndexParts('')).toEqual([])
  })
})

describe('composeIndexPartsText', () => {
  it('composes the popover\'s rows into the cell text', () => {
    expect(composeIndexPartsText([
      { column: 'a' },
      { column: 'b', prefix: 10 },
      { column: 'c', desc: true },
      { column: 'd', prefix: 5, desc: true },
    ])).toBe('a, b(10), c DESC, d(5) DESC')
    expect(composeIndexPartsText([
      { expression: '`a` + 1' },
      { expression: 'LOWER(name)', desc: true },
    ])).toBe('(`a` + 1), (LOWER(name)) DESC')
  })

  it('skips the blank row waiting for input — no trailing comma', () => {
    expect(composeIndexPartsText([
      { column: 'a' },
      { column: '', prefix: undefined, desc: false, expression: '' },
    ])).toBe('a')
    expect(composeIndexPartsText([
      { column: '', prefix: undefined, desc: false, expression: '' },
    ])).toBe('')
  })

  it('round-trips through parse as an identity', () => {
    const text = 'city, name(10) DESC, (`a` + 1)'
    expect(composeIndexPartsText(parseIndexParts(text) ?? [])).toBe(text)
  })
})
