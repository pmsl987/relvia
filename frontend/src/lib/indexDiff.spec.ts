import { describe, expect, it } from 'vitest'

import type { IndexMeta } from '@/api/metadata'
import type { StructureDraftIndex } from '@/lib/indexDiff'
import { diffIndexes } from '@/lib/indexDiff'

function currentIndex(overrides: Partial<IndexMeta>): IndexMeta {
  return {
    name: 'k_a',
    columns: ['a'],
    unique: false,
    kind: 'BTREE',
    parts: [{ column: 'a', prefix: 0, desc: false, expression: '' }],
    ...overrides,
  }
}

function draftRow(overrides: Partial<StructureDraftIndex>): StructureDraftIndex {
  return {
    id: 1,
    origin: 'k_a',
    name: 'k_a',
    kind: '',
    unique: null,
    partsText: 'a',
    invisible: '',
    comment: null,
    ...overrides,
  }
}

describe('diffIndexes', () => {
  it('an untouched set yields no changes', () => {
    const current = [currentIndex({}), currentIndex({ name: 'k_b', columns: ['b'], parts: [{ column: 'b', prefix: 0, desc: false, expression: '' }] })]
    const draft = [draftRow({}), draftRow({ id: 2, origin: 'k_b', name: 'k_b', partsText: 'b' })]
    expect(diffIndexes(current, draft)).toEqual([])
  })

  it('the wire\'s omitted zero fields (desc/prefix/expression) fold to the echo', () => {
    // omitempty drops the zero fields on the wire — the current part row
    // carries only the column name.
    const current = [currentIndex({ parts: [{ column: 'a' }] })]
    expect(diffIndexes(current, [draftRow({ partsText: '`a`' })])).toEqual([])
  })

  it('an unclaimed current index drops (whole-grid semantics)', () => {
    const current = [currentIndex({}), currentIndex({ name: 'k_b', columns: ['b'], parts: [{ column: 'b', prefix: 0, desc: false, expression: '' }] })]
    expect(diffIndexes(current, [draftRow({})])).toEqual([
      { kind: 'drop', origin: 'k_b' },
    ])
  })

  it('a name-only change classifies as rename', () => {
    const changes = diffIndexes([currentIndex({})], [draftRow({ name: 'k_renamed' })])
    expect(changes).toEqual([{ kind: 'rename', origin: 'k_a', index: expect.anything() }])
  })

  it('a unique flip classifies as redefine with the unique field', () => {
    const changes = diffIndexes([currentIndex({})], [draftRow({ unique: true })])
    expect(changes).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['unique'] },
    ])
  })

  it('a parts-text edit marks the parts field; prefix spelling folds', () => {
    const changes = diffIndexes([currentIndex({})], [draftRow({ partsText: 'a(5)' })])
    expect(changes).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['parts'] },
    ])
    // Column names compare verbatim (case-sensitive storage); prefix
    // 0 and an absent prefix count as the same.
    const same = diffIndexes([currentIndex({})], [draftRow({ partsText: 'a' })])
    expect(same).toEqual([])
  })

  it('an expression edit compares through the quote-aware fold', () => {
    const current = [
      currentIndex({
        columns: [],
        parts: [{ column: '', prefix: 0, desc: false, expression: '`a` + 1' }],
      }),
    ]
    expect(diffIndexes(current, [draftRow({ partsText: '(`A`+1)' })])).toEqual([])
    expect(diffIndexes(current, [draftRow({ partsText: '(`a` + 2)' })])).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['parts'] },
    ])
  })

  it('invisible and comment edits mark their fields', () => {
    const changes = diffIndexes([currentIndex({})], [draftRow({ invisible: 'on' })])
    expect(changes).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['invisible'] },
    ])
    const cleared = diffIndexes(
      [currentIndex({ comment: 'lookup' })],
      [draftRow({ comment: '' })],
    )
    expect(cleared).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['comment'] },
    ])
  })

  it('a new row adds; a row kind staging diverges', () => {
    const adds = diffIndexes([], [
      { id: 1, origin: null, name: 'k_new', kind: '', unique: null, partsText: 'a', invisible: '', comment: null },
    ])
    expect(adds).toEqual([{ kind: 'add', index: expect.anything() }])
    const kindFlip = diffIndexes([currentIndex({})], [draftRow({ kind: 'hash' })])
    expect(kindFlip).toEqual([
      { kind: 'redefine', origin: 'k_a', index: expect.anything(), fields: ['kind'] },
    ])
  })
})
