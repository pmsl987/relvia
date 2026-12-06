import { describe, expect, it } from 'vitest'

import type { StructureDraftIndex } from './indexDiff'
import {
  INDEX_COLUMN_SPEC,
  INDEX_FIELD_COLUMNS,
  INDEX_SELECTION_CLEAR_TEXT,
  INDEX_TEXT_COLUMNS,
  indexRowValues,
} from './indexGridColumns'

describe('indexGridColumns', () => {
  // External baselines: the maps' expected shapes written out, so a
  // broken spec array (wrong order, lost entry, dropped toggle) fails
  // against a fixed expectation instead of a self-derived one.
  it("the column order is the grid display order", () => {
    expect(INDEX_COLUMN_SPEC.map((column) => column.name)).toEqual([
      'Name',
      'Columns',
      'Unique',
      'Kind',
      'Comment',
    ])
    expect(INDEX_COLUMN_SPEC.map((column) => column.field)).toEqual([
      'name',
      'parts',
      'unique',
      'kind',
      'comment',
    ])
  })

  it("the derived maps carry the spec expected shape", () => {
    expect(INDEX_FIELD_COLUMNS).toEqual({ name: 0, parts: 1, unique: 2, kind: 3, comment: 4 })
    expect(INDEX_TEXT_COLUMNS).toEqual({
      Name: 'name',
      Columns: 'parts',
      Kind: 'kind',
      Comment: 'comment',
    }) // Unique is a toggle: no text verb
    expect(INDEX_SELECTION_CLEAR_TEXT).toEqual({ Columns: '', Kind: '', Comment: '' })
  })

  it('aligns the row values to the spec slots', () => {
    const row: StructureDraftIndex = {
      id: 1,
      origin: 'k',
      name: 'n',
      kind: '',
      unique: null,
      partsText: 'a',
      invisible: '',
      comment: null,
    }
    const values = indexRowValues(row, { kind: 'BTREE', unique: false })
    expect(values).toHaveLength(INDEX_COLUMN_SPEC.length)
    expect(values[INDEX_FIELD_COLUMNS.name]).toBe('n')
    expect(values[INDEX_FIELD_COLUMNS.parts]).toBe('a')
    expect(values[INDEX_FIELD_COLUMNS.unique]).toBe(false)
    expect(values[INDEX_FIELD_COLUMNS.kind]).toBe('BTREE') // the staged '' carries the current kind
    expect(values[INDEX_FIELD_COLUMNS.comment]).toBe('')
  })
})
