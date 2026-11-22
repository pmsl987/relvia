import { describe, expect, it } from 'vitest'

import { findGridMatches } from './gridFind'

describe('findGridMatches', () => {
  const rows = [
    ['alice', 30, null],
    ['Bob', null, { nested: 'alice' }],
  ]

  it('matches case-insensitively across all rows in column order', () => {
    expect(findGridMatches(rows, [0, 1, 2], 'ALICE')).toEqual([
      { row: 0, column: 0 },
      { row: 1, column: 2 },
    ])
  })

  it('reads null as its NULL mirror and objects as their JSON', () => {
    expect(findGridMatches(rows, [0, 1, 2], 'null')).toEqual([
      { row: 0, column: 2 },
      { row: 1, column: 1 },
    ])
    expect(findGridMatches(rows, [0, 1, 2], 'nested')).toEqual([{ row: 1, column: 2 }])
  })

  it('walks the given column order within a row — the visual order, not the raw one', () => {
    // reading order is row-major; the column order decides which match
    // inside one row the walk reaches first
    const row = ['needle', null, 'needle']
    expect(findGridMatches([row], [2, 0, 1], 'needle')).toEqual([
      { row: 0, column: 2 },
      { row: 0, column: 0 },
    ])
    expect(findGridMatches([row], [0, 1, 2], 'needle')).toEqual([
      { row: 0, column: 0 },
      { row: 0, column: 2 },
    ])
  })

  it('matches nothing on an empty query', () => {
    expect(findGridMatches(rows, [0, 1, 2], '')).toEqual([])
  })
})
