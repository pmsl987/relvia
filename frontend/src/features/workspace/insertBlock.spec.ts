import { describe, expect, it } from 'vitest'
import { insertBlockPasteRow, insertBlockRowAt, partitionRowRefs } from './insertBlock'

const inserts = [{ id: 'a' }, { id: 'b' }]
const current = 10

describe('insertBlockRowAt', () => {
  it('resolves only inside the block — the current prefix and the tail beyond are null', () => {
    expect(insertBlockRowAt(inserts, current, 9)).toBeNull()
    expect(insertBlockRowAt(inserts, current, 10)).toEqual({ kind: 'identity', rowId: 'a' })
    expect(insertBlockRowAt(inserts, current, 11)).toEqual({ kind: 'identity', rowId: 'b' })
    expect(insertBlockRowAt(inserts, current, 12)).toBeNull()
  })

  it('resolves against the current count the page currently holds', () => {
    // a page swap shrinks the current prefix — the block's seam moves with it
    expect(insertBlockRowAt(inserts, 4, 4)).toEqual({ kind: 'identity', rowId: 'a' })
    expect(insertBlockRowAt(inserts, 4, 10)).toBeNull()
  })
})

describe('insertBlockPasteRow', () => {
  it('never resolves a current row — a data anchor cannot grow the block', () => {
    expect(insertBlockPasteRow(inserts, current, 9, () => 'grown')).toBeNull()
  })

  it('reuses the rows that render and grows one per overflow line', () => {
    expect(insertBlockPasteRow(inserts, current, 10, () => 'grown')).toEqual({
      kind: 'identity',
      rowId: 'a',
    })
    expect(insertBlockPasteRow(inserts, current, 12, () => 'grown')).toEqual({
      kind: 'identity',
      rowId: 'grown',
    })
  })

  it('stops the walk while an apply owns the buffer (grow returns no id)', () => {
    expect(insertBlockPasteRow(inserts, current, 12, () => '')).toBeNull()
  })
})

describe('partitionRowRefs', () => {
  it('splits a mixed batch by kind, order kept within each side', () => {
    const refs = [
      { kind: 'coordinate' as const, index: 3, pageEpoch: 7 },
      { kind: 'identity' as const, rowId: 'a' },
      { kind: 'coordinate' as const, index: 0, pageEpoch: 7 },
      { kind: 'identity' as const, rowId: 'b' },
    ]
    expect(partitionRowRefs(refs)).toEqual({ currentRows: [3, 0], insertIds: ['a', 'b'] })
  })
})
