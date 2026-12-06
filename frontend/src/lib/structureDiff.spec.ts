import { describe, expect, it } from 'vitest'
import type { ColumnMeta } from '@/api/metadata'
import { changedFields, diffStructure, type StructureDraftColumn } from './structureDiff'

function currentColumn(overrides: Partial<ColumnMeta> = {}): ColumnMeta {
  return {
    name: 'label',
    type: 'varchar(50)',
    nullable: true,
    is_primary: false,
    comment: '',
    ...overrides,
  }
}

function draftRow(overrides: Partial<StructureDraftColumn> = {}): StructureDraftColumn {
  return {
    id: 1,
    origin: 'label',
    name: 'label',
    type: 'varchar(50)',
    nullable: true,
    default: null,
    comment: '',
    primary: false,
    autoIncrement: 'off',
    onUpdate: '',
    charset: '',
    collation: '',
    invisible: 'off',
    ...overrides,
  }
}

describe('changedFields', () => {
  it('reports no fields on an unchanged row', () => {
    expect(changedFields(currentColumn(), draftRow())).toEqual([])
  })

  it('folds type spelling (case, whitespace) — no phantom change', () => {
    expect(changedFields(currentColumn(), draftRow({ type: 'VARCHAR ( 50 )' }))).toEqual([])
    expect(changedFields(currentColumn(), draftRow({ type: 'varchar(80)' }))).toEqual(['type'])
  })

  it('carries an empty type text — a cleared Type cell is not an edit', () => {
    expect(changedFields(currentColumn(), draftRow({ type: '' }))).toEqual([])
  })

  it('keeps whitespace inside quoted type values — an edited enum space is a real change', () => {
    const current = currentColumn({ type: "enum('a b','c')" })
    // Deleting the value's inner space is an edit, not a respelling.
    expect(changedFields(current, draftRow({ type: "enum('ab','c')" }))).toEqual(['type'])
    expect(changedFields(current, draftRow({ type: "ENUM('a b','c')" }))).toEqual([])
  })

  it('treats an explicit NULL and no clause as the same default on a nullable column', () => {
    // Both server spellings, one clause — without this every 8.0
    // table would flag a phantom default change.
    expect(changedFields(currentColumn(), draftRow({ default: 'NULL' }))).toEqual([])
    expect(changedFields(
      currentColumn({ default: 'NULL' }),
      draftRow({ default: null }),
    )).toEqual([])
    // On a NOT NULL column the two states stay distinct.
    expect(changedFields(
      currentColumn({ nullable: false, default: null }),
      draftRow({ nullable: false, default: 'NULL' }),
    )).toEqual(['default'])
  })

  it('distinguishes all three default states on the same column', () => {
    const fromNone = currentColumn({ nullable: false, default: null })
    expect(changedFields(fromNone, draftRow({ nullable: false, default: null }))).toEqual([])
    expect(changedFields(fromNone, draftRow({ nullable: false, default: '' }))).toEqual(['default'])
    expect(changedFields(fromNone, draftRow({ nullable: false, default: 'user' }))).toEqual(['default'])
  })

  it('trims the name before comparing', () => {
    expect(changedFields(currentColumn(), draftRow({ name: ' label ' }))).toEqual([])
    expect(changedFields(currentColumn(), draftRow({ name: 'title' }))).toEqual(['name'])
  })
})

describe('diffStructure', () => {
  it('returns nothing for a no-op draft', () => {
    const original = [currentColumn(), currentColumn({ name: 'id', type: 'int', nullable: false })]
    const draft = [
      draftRow(),
      draftRow({ id: 2, origin: 'id', name: 'id', type: 'int', nullable: false }),
    ]
    expect(diffStructure(original, draft)).toEqual([])
  })

  it('reports a rename as one modify carrying only the name field — never add+drop', () => {
    const original = [currentColumn()]
    const draft = [draftRow({ name: 'title' })]
    const changes = diffStructure(original, draft)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'modify', origin: 'label', fields: ['name'] })
  })

  it('reports new rows as adds and unclaimed current columns as drops', () => {
    const original = [currentColumn(), currentColumn({ name: 'legacy' })]
    const draft = [
      draftRow(),
      draftRow({ id: 2, origin: null, name: 'fresh', type: 'int', default: null }),
    ]
    const changes = diffStructure(original, draft)
    expect(changes).toHaveLength(2)
    expect(changes).toContainEqual(expect.objectContaining({ kind: 'add', column: expect.objectContaining({ name: 'fresh' }) }))
    expect(changes).toContainEqual({ kind: 'drop', origin: 'legacy' })
  })

  it('reports a position change as a modify carrying only the position field', () => {
    const original = [currentColumn(), currentColumn({ name: 'id', type: 'int', nullable: false })]
    // Swap the two rows' order: the longest sorted subsequence keeps
    // one row put (the plan's own fewest-moves rule), the other moves.
    const draft = [
      draftRow({ id: 2, origin: 'id', name: 'id', type: 'int', nullable: false }),
      draftRow(),
    ]
    const changes = diffStructure(original, draft)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'modify', fields: ['position'] })
  })

  it('collects multiple changed fields on one row', () => {
    const changes = diffStructure(
      [currentColumn()],
      [draftRow({ type: 'varchar(10)', nullable: false, comment: 'wording' })],
    )
    expect(changes).toEqual([{
      kind: 'modify',
      origin: 'label',
      column: expect.objectContaining({ type: 'varchar(10)' }),
      fields: ['type', 'nullable', 'comment'],
    }])
  })
})
