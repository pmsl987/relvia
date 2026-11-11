import { describe, expect, it, vi } from 'vitest'
import { useTableEdit } from './useTableEdit'

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  rpcErrorMessage: (error: unknown): string => String(error),
}))

/** originals[row][col] with columns id/name; the harness keeps the
 *  context's original() lookup aligned with what the grid would feed. */
function harness(originals: unknown[][]) {
  const columns = ['id', 'name']
  return useTableEdit(() => ({
    connectionId: 'c',
    schema: 's',
    table: 't',
    primaryKey: 'id',
    original: (row, column) => originals[row]?.[columns.indexOf(column)] ?? null,
  }))
}

describe('useTableEdit stageColumn', () => {
  it('stages every row of the range in one batch', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    edit.stageColumn('name', 'x', 3)
    expect(edit.pending.value).toEqual({ rows: 3, cells: 3 })
    expect(edit.changeSet.value).toEqual([
      { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
      { key_values: [2], sets: [{ column: 'name', value: 'x' }] },
      { key_values: [3], sets: [{ column: 'name', value: 'x' }] },
    ])
  })

  it('drops rows already holding the value', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'x'],
    ])
    edit.stageColumn('name', 'x', 2)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1 })
    expect(edit.changeSet.value).toEqual([
      { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
    ])
  })

  it('overwrites a previous per-cell stage', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageColumn('name', 'x', 2)
    expect(edit.changeSet.value).toEqual([
      { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
      { key_values: [2], sets: [{ column: 'name', value: 'x' }] },
    ])
  })

  it('filling with the original value unstages prior edits on that column', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageColumn('name', 'a', 2)
    // row 0 unwinds to its original; row 1 (original 'b') stages the fill
    expect(edit.changeSet.value).toEqual([
      { key_values: [2], sets: [{ column: 'name', value: 'a' }] },
    ])
  })

  it('preserves other staged columns of the same row', () => {
    const wide = useTableEdit(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      primaryKey: 'id',
      original: (row, column) =>
        row === 0 ? (column === 'id' ? 1 : column === 'name' ? 'a' : 'note-1') : null,
    }))
    wide.stageCell(0, 'note', 'changed')
    wide.stageColumn('name', 'x', 1)
    expect(wide.changeSet.value).toEqual([
      { key_values: [1], sets: [{ column: 'note', value: 'changed' }, { column: 'name', value: 'x' }] },
    ])
  })
})
