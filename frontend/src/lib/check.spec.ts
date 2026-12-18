import { describe, expect, it } from 'vitest'
import { diffChecks, type StructureDraftCheck } from './checkDiff'
import { checkRowValues, CHECK_TEXT_COLUMNS } from './checkGridColumns'
import type { CheckMeta } from '@/api/metadata'

function draftRow(overrides: Partial<StructureDraftCheck> = {}): StructureDraftCheck {
  return {
    id: 1,
    origin: 'orders_chk_1',
    name: 'orders_chk_1',
    expression: '`total` >= 0',
    enforced: null,
    ...overrides,
  }
}

function currentRow(overrides: Partial<CheckMeta> = {}): CheckMeta {
  return {
    name: 'orders_chk_1',
    expression: '`total` >= 0',
    enforced: true,
    ...overrides,
  }
}

describe('diffChecks', () => {
  it('an untouched row renders nothing; a dropped current name is a drop', () => {
    expect(diffChecks([currentRow()], [draftRow()])).toEqual([])
    expect(diffChecks([currentRow()], [])).toEqual([{ kind: 'drop', origin: 'orders_chk_1' }])
  })

  it('a new row is an add; any definition change is a redefine naming the fields', () => {
    expect(diffChecks([], [draftRow({ origin: null })])).toEqual([
      { kind: 'add', check: expect.objectContaining({ name: 'orders_chk_1' }) },
    ])
    const changes = diffChecks(
      [currentRow()],
      [draftRow({ expression: '`total` > 0' })],
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'redefine', fields: ['expression'] })
  })

  it('an enforced flip names the enforced field; a nil stage never reads as one', () => {
    expect(diffChecks([currentRow()], [draftRow({ enforced: false })])).toHaveLength(1)
    expect(diffChecks([currentRow({ enforced: false })], [draftRow()])).toEqual([])
    expect(diffChecks([currentRow()], [draftRow({ enforced: true })])).toEqual([])
  })

  it('the condition compares by its trimmed text', () => {
    expect(diffChecks([currentRow()], [draftRow({ expression: '  `total` >= 0  ' })])).toEqual([])
    expect(diffChecks([currentRow()], [draftRow({ expression: '`total` >= 1' })])).toHaveLength(1)
  })

  it('a rename and a condition change land as one redefine naming both fields', () => {
    const changes = diffChecks(
      [currentRow()],
      [draftRow({ name: 'orders_chk_2', expression: '`total` > 0' })],
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'redefine', fields: ['name', 'expression'] })
  })
})

describe('checkGridColumns', () => {
  it('the text verbs skip the toggle column', () => {
    expect(Object.keys(CHECK_TEXT_COLUMNS).sort()).toEqual(['Expression', 'Name'])
  })

  it('the untouched enforced carries the current value; a new row reads the server default', () => {
    expect(checkRowValues(draftRow(), { enforced: true })).toEqual([
      'orders_chk_1',
      '`total` >= 0',
      true,
    ])
    expect(checkRowValues(draftRow({ enforced: false }), { enforced: true })).toEqual([
      'orders_chk_1',
      '`total` >= 0',
      false,
    ])
    expect(checkRowValues(draftRow({ origin: null }), undefined)).toEqual([
      'orders_chk_1',
      '`total` >= 0',
      true,
    ])
  })
})
