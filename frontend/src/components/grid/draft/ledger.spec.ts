import { describe, expect, it } from 'vitest'
import { fold, undo, type DraftAction, type DraftRowIdentity } from './ledger'
import type { CoordinateRowRef, IdentityRowRef } from './refs'

interface Row extends DraftRowIdentity {
  name: string
  parts: string
}

const base: Row[] = [
  { id: 1, origin: 'a', name: 'a', parts: '' },
  { id: 2, origin: 'b', name: 'b', parts: '' },
]

const id = (rowId: number): IdentityRowRef<number> => ({ kind: 'identity', rowId })
const cell = (row: number, field: string, after: unknown): DraftAction => ({
  ops: [{ kind: 'cell', row: id(row), field, after }],
})

describe('ledger fold', () => {
  it('writes the addressed row only, the last write on a field winning', () => {
    const view = fold(base, [cell(2, 'name', 'x'), cell(1, 'parts', 'p'), cell(2, 'name', 'y')])
    expect(view.map((row) => row.name)).toEqual(['a', 'y'])
    expect(view[0]?.parts).toBe('p')
    expect(view[1]?.parts).toBe('')
  })

  it('drops a cell write on a deleted row, and ops on a row the view lost', () => {
    const remove: DraftAction = { ops: [{ kind: 'rowDelete', row: id(2) }] }
    const view = fold(base, [
      remove,
      cell(2, 'name', 'x'), // deleted rows take no writes
      remove, // a second delete on the dimmed row is a no-op
    ])
    expect(view).toHaveLength(2)
    expect(view[1]?.name).toBe('b')
    expect(view[1]?.deleted).toBe(true)

    const fresh: Row = { id: 3, origin: null, name: '', parts: '' }
    const add: DraftAction = { ops: [{ kind: 'rowAdd', row: id(3), entity: fresh }] }
    const grown = fold(base, [add, { ops: [{ kind: 'rowDelete', row: id(3) }] }])
    expect(grown.map((row) => row.id)).toEqual([1, 2]) // the brand-new row leaves outright
    const afterGone = fold(base, [add, { ops: [{ kind: 'rowDelete', row: id(3) }] }, cell(3, 'name', 'x')])
    expect(afterGone).toHaveLength(2) // ops on a removed row no-op
  })

  it('restores a dimmed row, the delete and restore pairing round-tripping', () => {
    const toggle: DraftAction = {
      ops: [
        { kind: 'rowDelete', row: id(1) },
        { kind: 'rowRestore', row: id(1) },
        { kind: 'rowDelete', row: id(2) },
      ],
    }
    const view = fold(base, [toggle])
    expect(view.map((row) => row.deleted)).toEqual([false, true])
  })

  it('adds at the tail and re-seats by move: add then move composes an insert-before', () => {
    const fresh: Row = { id: 3, origin: null, name: 'c', parts: '' }
    const inserted: DraftAction = {
      ops: [
        { kind: 'rowAdd', row: id(3), entity: fresh },
        { kind: 'rowMove', row: id(3), to: 1 },
      ],
    }
    expect(fold(base, [inserted]).map((row) => row.id)).toEqual([1, 3, 2])
    expect(fold(base, [{ ops: [{ kind: 'rowAdd', row: id(3), entity: fresh }] }]).map((row) => row.id)).toEqual([
      1, 2, 3,
    ])
    // A move clamps to the view and drops a move to the same slot.
    const clamp: DraftAction = { ops: [{ kind: 'rowMove', row: id(1), to: 99 }] }
    expect(fold(base, [clamp]).map((row) => row.id)).toEqual([2, 1])
    const sameSeat: DraftAction = { ops: [{ kind: 'rowMove', row: id(1), to: 0 }] }
    expect(fold(base, [sameSeat]).map((row) => row.id)).toEqual([1, 2])
  })

  it('addresses coordinate rows by their index', () => {
    const coordinate: CoordinateRowRef = { kind: 'coordinate', index: 0, pageEpoch: 7 }
    const view = fold(base, [{ ops: [{ kind: 'cell', row: coordinate, field: 'name', after: 'z' }] }])
    expect(view[0]?.name).toBe('z')
  })

  it('leaves the snapshot and the log untouched; undo pops the tail action', () => {
    const log: DraftAction[] = [cell(1, 'name', 'x'), cell(2, 'parts', 'p')]
    const view = fold(base, log)
    expect(view[0]?.name).toBe('x')
    expect(base[0]?.name).toBe('a') // the snapshot keeps its values
    expect(log).toHaveLength(2) // the log keeps its actions

    const undone = undo(log)
    expect(undone).toHaveLength(1)
    const earlier = fold(base, undone)
    expect(earlier.map((row) => row.name)).toEqual(['x', 'b'])
    expect(earlier[1]?.parts).toBe('')
  })

  it('clones rows per fold — prior views never share row objects', () => {
    const first = fold(base, [cell(1, 'name', 'x')])
    const second = fold(base, [cell(1, 'name', 'x')])
    expect(first[0]).not.toBe(second[0])
    expect(first[0]).not.toBe(base[0])
  })
})
