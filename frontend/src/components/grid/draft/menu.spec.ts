import { describe, expect, it } from 'vitest'
import type { Component } from 'vue'
import { collapseDividers, useDraftMenu, type MenuEntry, type MenuIO } from './menu'
import type { CellMenuPayload } from '../contract'

// The scope snapshot is the contract: the hosts' verbs run against it
// after the menu closes, so the buckets, the revert targets and the
// suppression rules captured here are the behavior, not rendering.

const io: MenuIO<number> = {
  rowAt: (rowIndex) => {
    if (rowIndex === 0) return { id: 10, deleted: false }
    if (rowIndex === 1) return { id: 11, deleted: true, isNew: false }
    if (rowIndex === 2) return { id: 12, deleted: false, isNew: true }
    return null
  },
}

function payload(overrides: Partial<CellMenuPayload> = {}): CellMenuPayload {
  return {
    x: 1,
    y: 2,
    row: 0,
    column: 'name',
    value: 'a',
    selectionText: null,
    selection: null,
    ...overrides,
  }
}

function opened(overrides: Partial<CellMenuPayload> = {}, menuIO: MenuIO<number> = io) {
  const { scope, open } = useDraftMenu(menuIO)
  open(payload(overrides))
  return scope.value
}

describe('useDraftMenu scope snapshot', () => {
  it('a row miss keeps the menu closed', () => {
    expect(opened({ row: 9 })).toBeNull()
  })

  it('the snapshot carries the anchor cell, its raw value and its row state', () => {
    const scope = opened({ value: null })
    expect(scope).toMatchObject({
      x: 1,
      y: 2,
      rowIndex: 0,
      column: 'name',
      value: null,
      text: 'NULL',
      rowId: 10,
      rowDeleted: false,
    })
  })

  it('a spanning selection splits current and staged-deleted rows into buckets', () => {
    const scope = opened({
      selection: {
        rows: [0, 1],
        cells: [
          { row: 0, column: 'name' },
          { row: 1, column: 'name' },
        ],
      },
    })
    expect(scope?.removeBatchIds).toEqual([10])
    expect(scope?.restoreBatchIds).toEqual([11])
  })

  it('a one-row selection keeps the single-row verbs (no buckets)', () => {
    const scope = opened({
      row: 1,
      selection: { rows: [1], cells: [{ row: 1, column: 'name' }] },
    })
    expect(scope?.removeBatchIds).toBeNull()
    expect(scope?.restoreBatchIds).toBeNull()
    expect(scope?.rowDeleted).toBe(true)
  })

  it('the selection cells pass through named', () => {
    const scope = opened({
      selection: { rows: [0], cells: [{ row: 0, column: 'note' }] },
    })
    expect(scope?.selectedCells).toEqual([{ row: 0, column: 'note' }])
  })
})

describe('useDraftMenu revert targets', () => {
  const revertingIO: MenuIO<number> = {
    ...io,
    revert: {
      fieldOf: (column) => (column === 'name' ? 'name' : null),
      stagedFieldsOf: (rowId) => (rowId === 10 ? new Set(['name']) : new Set()),
    },
  }

  it('absent revert capability keeps every revert target off the scope', () => {
    const scope = opened()
    expect(scope?.unstageCell).toBeNull()
    expect(scope?.unstageCellBatch).toBeNull()
  })

  it('a staged focused cell offers the single revert', () => {
    const scope = opened(undefined, revertingIO)
    expect(scope?.unstageCell).toEqual({ rowId: 10, field: 'name' })
  })

  it('an unstaged cell offers nothing', () => {
    const scope = opened({ row: 1 }, revertingIO)
    expect(scope?.unstageCell).toBeNull()
  })

  it('a spanning selection suppresses the single revert and fills the batch', () => {
    const scope = opened(
      {
        selection: {
          rows: [0, 1],
          cells: [
            { row: 0, column: 'name' },
            { row: 1, column: 'name' },
          ],
        },
      },
      revertingIO,
    )
    expect(scope?.unstageCell).toBeNull()
    expect(scope?.unstageCellBatch).toEqual([{ rowId: 10, field: 'name' }])
  })

  it('new rows have no current value to return to — no revert target', () => {
    const scope = opened({ row: 2 }, revertingIO)
    expect(scope?.unstageCell).toBeNull()
    expect(scope?.unstageCellBatch).toBeNull()
  })
})

describe('useDraftMenu stamp', () => {
  let epoch = 1
  const stampedIO: MenuIO<number> = {
    ...io,
    stamp: () => epoch,
  }

  it('the snapshot carries the host’s open-time stamp', () => {
    const { scope, open } = useDraftMenu(stampedIO)
    open(payload())
    epoch = 2
    expect(scope.value?.stamp).toBe(1)
  })

  it('an absent signal leaves the stamp undefined', () => {
    expect(opened()?.stamp).toBeUndefined()
  })
})

describe('collapseDividers', () => {
  const icon = {} as Component

  const item = (verb: string): MenuEntry<number> => ({
    verb,
    icon,
    label: () => verb,
    run: () => {},
  })

  const divider = (verb: string): MenuEntry<number> => ({ verb, divider: true })

  const a = item('a')
  const b = item('b')
  const d1 = divider('d1')
  const d2 = divider('d2')

  it('keeps dividers between entries', () => {
    const entries = [a, d1, b, d2, item('c')]
    expect(collapseDividers(entries)).toEqual(entries)
  })

  it('drops a leading divider', () => {
    expect(collapseDividers([divider('d'), a])).toEqual([a])
  })

  it('drops a trailing divider', () => {
    expect(collapseDividers([a, divider('d')])).toEqual([a])
  })

  it('collapses consecutive dividers into one', () => {
    expect(collapseDividers([a, d1, d2, b])).toEqual([a, d1, b])
  })

  it('collapses a lone divider to an empty run', () => {
    expect(collapseDividers([divider('d')])).toEqual([])
  })
})
