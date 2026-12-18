import { describe, expect, it } from 'vitest'
import { composeReferenceText, parseReferenceText } from './parseReference'
import { diffForeignKeys, type StructureDraftForeignKey } from './foreignKeyDiff'
import { foreignKeyRowValues, FOREIGN_KEY_TEXT_COLUMNS } from './foreignKeyGridColumns'
import type { ForeignKeyMeta } from '@/api/metadata'

function draftRow(overrides: Partial<StructureDraftForeignKey> = {}): StructureDraftForeignKey {
  return {
    id: 1,
    origin: 'fk_a',
    name: 'fk_a',
    columns: ['a'],
    referenceText: 'other(id)',
    onUpdate: '',
    onDelete: '',
    ...overrides,
  }
}

function currentRow(overrides: Partial<ForeignKeyMeta> = {}): ForeignKeyMeta {
  return {
    name: 'fk_a',
    columns: ['a'],
    ref_table: 'other',
    ref_columns: ['id'],
    on_update: 'NO ACTION',
    on_delete: 'NO ACTION',
    ...overrides,
  }
}

describe('parseReferenceText', () => {
  it('parses the table(column, column) shape', () => {
    expect(parseReferenceText('customers(id, tenant_id)')).toEqual({
      table: 'customers',
      columns: ['id', 'tenant_id'],
    })
  })

  it('strips backquotes from the table and the columns', () => {
    expect(parseReferenceText('`customers`(`id`)')).toEqual({
      table: 'customers',
      columns: ['id'],
    })
  })

  it('reads a quoted table name with a comma-bearing column list', () => {
    // A backquoted table may carry spaces, and the splitter must keep
    // the shared scanner's quote-and-depth rules (the '' pair inside a
    // quoted span stays a span — the shared sqlText splitter's
    // sentinel).
    expect(parseReferenceText('`order items`(id, tenant_id)')).toEqual({
      table: 'order items',
      columns: ['id', 'tenant_id'],
    })
  })

  it('fails soft on shapes it cannot route', () => {
    expect(parseReferenceText('customers')).toBeNull() // no columns
    expect(parseReferenceText('customers()')).toBeNull() // empty list
    expect(parseReferenceText('other_db.customers(id)')).toBeNull() // cross-schema spelling
    expect(parseReferenceText('customers(id + 1)')).toBeNull() // not a column reference
    expect(parseReferenceText('customers(,id)')).toBeNull() // a blank column slot
    expect(parseReferenceText('')).toBeNull()
  })

  it('compose is the parse inverse on parsed rows', () => {
    const text = 'customers(id, tenant_id)'
    expect(composeReferenceText(parseReferenceText(text)!)).toBe(text)
  })
})

describe('diffForeignKeys', () => {
  it('an untouched row renders nothing; a dropped current name is a drop', () => {
    expect(diffForeignKeys([currentRow()], [draftRow()])).toEqual([])
    expect(diffForeignKeys([currentRow()], [])).toEqual([{ kind: 'drop', origin: 'fk_a' }])
  })

  it('a new row is an add; any definition change is a redefine naming the fields', () => {
    expect(diffForeignKeys([], [draftRow({ origin: null })])).toEqual([
      { kind: 'add', fk: expect.objectContaining({ name: 'fk_a' }) },
    ])
    const changes = diffForeignKeys(
      [currentRow()],
      [draftRow({ onDelete: 'cascade' })],
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'redefine', fields: ['on_delete'] })
  })

  it('the NO ACTION / RESTRICT synonym folds in the comparison only', () => {
    expect(diffForeignKeys([currentRow()], [draftRow({ onUpdate: 'restrict' })])).toEqual([])
    expect(diffForeignKeys([currentRow()], [draftRow({ onUpdate: 'cascade' })])).toHaveLength(1)
  })

  it('the comparison is case-insensitive across the server spellings', () => {
    // the staged word is lowercase; the current side keeps the server's
    // own spelling
    expect(diffForeignKeys([currentRow()], [draftRow({ onUpdate: 'no action' })])).toEqual([])
    expect(diffForeignKeys([currentRow({ on_update: 'RESTRICT' })], [draftRow({ onUpdate: 'restrict' })])).toEqual([])
  })

  it('an untouched action never reads as a change (the current value carries)', () => {
    expect(diffForeignKeys([currentRow({ on_update: 'CASCADE', on_delete: 'SET NULL' })], [draftRow()])).toEqual([])
  })

  it('column order is part of the definition', () => {
    const changes = diffForeignKeys(
      [currentRow()],
      [draftRow({ columns: ['b', 'a'], referenceText: 'other(id)' })],
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ fields: ['columns'] })
  })
})

describe('foreignKeyGridColumns', () => {
  it('the text verbs cover every non-toggle column (the grid has no toggle)', () => {
    expect(Object.keys(FOREIGN_KEY_TEXT_COLUMNS).sort()).toEqual([
      'Columns',
      'Name',
      'On Delete',
      'On Update',
      'Reference',
    ])
  })

  it('the untouched actions carry the current words; a touched row rides its own DDL spelling', () => {
    expect(
      foreignKeyRowValues(
        { name: 'fk', columnsText: 'a', referenceText: 'other(id)', onUpdate: '', onDelete: 'cascade' },
        { on_update: 'NO ACTION', on_delete: 'RESTRICT' },
      ),
    ).toEqual(['fk', 'a', 'other(id)', 'NO ACTION', 'CASCADE'])
    // No current row (a brand-new constraint): the server default shows.
    expect(
      foreignKeyRowValues(
        { name: 'fk', columnsText: '', referenceText: '', onUpdate: '', onDelete: '' },
        undefined,
      ),
    ).toEqual(['fk', '', '', 'NO ACTION', 'NO ACTION'])
  })
})
