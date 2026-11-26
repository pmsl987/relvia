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
  it('derives the slot and verb maps from the spec order', () => {
    INDEX_COLUMN_SPEC.forEach((column, slot) => {
      expect(INDEX_FIELD_COLUMNS[column.field]).toBe(slot)
      expect(INDEX_TEXT_COLUMNS[column.name]).toBe(column.toggle ? undefined : column.field)
    })
  })

  it('derives the clear whitelist from the clear-carrying entries', () => {
    for (const { name, clear } of INDEX_COLUMN_SPEC) {
      expect(INDEX_SELECTION_CLEAR_TEXT[name]).toBe(clear)
    }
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
    expect(values[INDEX_FIELD_COLUMNS.kind]).toBe('BTREE') // the staged '' carries the live kind
    expect(values[INDEX_FIELD_COLUMNS.comment]).toBe('')
  })
})
