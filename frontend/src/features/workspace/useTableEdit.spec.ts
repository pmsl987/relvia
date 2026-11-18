import { describe, expect, it, vi } from 'vitest'
import { applyChanges, cancelQuery } from '@/api/query'
import { useTableEdit } from './useTableEdit'

// RpcError stays a value import in the composable (instanceof checks).
vi.mock('@/api/rpc', () => ({
  RpcError: class extends Error {},
}))
vi.mock('@/api/query', () => ({
  applyChanges: vi.fn(() => Promise.resolve()),
  cancelQuery: vi.fn(() => Promise.resolve()),
}))

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  applyErrorMessage: (error: unknown): string => String(error),
}))

const mockedApply = vi.mocked(applyChanges)
const mockedCancel = vi.mocked(cancelQuery)

const appliedNothing = { updated_rows: 0, deleted_rows: 0, inserted_rows: 0 }

/** A promise the test settles on its own schedule (a slow apply). */
function held(): {
  promise: Promise<typeof appliedNothing>
  resolve: () => void
  reject: (error: unknown) => void
} {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<typeof appliedNothing>((res, rej) => {
    resolve = () => res(appliedNothing)
    reject = rej
  })
  return { promise, resolve, reject }
}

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

describe('useTableEdit columnPending', () => {
  it('counts staged cells across rows for one column only', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'x')
    edit.stageCell(1, 'name', 'y')
    edit.stageCell(1, 'id', 9)
    expect(edit.columnPending('name')).toBe(2)
    expect(edit.columnPending('id')).toBe(1)
    expect(edit.columnPending('absent')).toBe(0)
  })

  it('drops to zero once every cell reverts to its original', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'x')
    edit.unstageCell(0, 'name')
    expect(edit.columnPending('name')).toBe(0)
  })

  it('excludes rows staged for delete (their cells left the buffer)', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'x')
    edit.stageDelete(0)
    expect(edit.columnPending('name')).toBe(0)
  })

  it('unstageColumn drops the column everywhere and prunes empty rows', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'x')
    edit.stageCell(0, 'id', 9)
    edit.stageCell(1, 'name', 'y')
    edit.unstageColumn('name')
    expect(edit.columnPending('name')).toBe(0)
    expect(edit.columnPending('id')).toBe(1)
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [1], sets: [{ column: 'id', value: 9 }] }],
    })
  })
})

describe('useTableEdit stageColumn', () => {
  it('stages every row of the range in one batch', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    edit.stageColumn('name', 'x', 3)
    expect(edit.pending.value).toEqual({ rows: 3, cells: 3, deleted: 0 })
    expect(edit.changeSet.value).toEqual({
      updates: [
        { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
        { key_values: [2], sets: [{ column: 'name', value: 'x' }] },
        { key_values: [3], sets: [{ column: 'name', value: 'x' }] },
      ],
    })
  })

  it('drops rows already holding the value', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'x'],
    ])
    edit.stageColumn('name', 'x', 2)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0 })
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [1], sets: [{ column: 'name', value: 'x' }] }],
    })
  })

  it('overwrites a previous per-cell stage', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageColumn('name', 'x', 2)
    expect(edit.changeSet.value).toEqual({
      updates: [
        { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
        { key_values: [2], sets: [{ column: 'name', value: 'x' }] },
      ],
    })
  })

  it('filling with the original value unstages prior edits on that column', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageColumn('name', 'a', 2)
    // row 0 unwinds to its original; row 1 (original 'b') stages the fill
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [2], sets: [{ column: 'name', value: 'a' }] }],
    })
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
    expect(wide.changeSet.value).toEqual({
      updates: [
        { key_values: [1], sets: [{ column: 'note', value: 'changed' }, { column: 'name', value: 'x' }] },
      ],
    })
  })
})

describe('useTableEdit selection batches', () => {
  it('stageNulls stages null across the cell list', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageNulls([
      { row: 0, column: 'name' },
      { row: 1, column: 'name' },
    ])
    expect(edit.changeSet.value).toEqual({
      updates: [
        { key_values: [1], sets: [{ column: 'name', value: null }] },
        { key_values: [2], sets: [{ column: 'name', value: null }] },
      ],
    })
  })

  it('stageNulls drops cells already null and skips deleted rows', () => {
    const edit = harness([
      [1, 'a'],
      [2, null],
      [3, 'c'],
    ])
    edit.stageDelete(2)
    edit.stageNulls([
      { row: 0, column: 'name' },
      { row: 1, column: 'name' },
      { row: 2, column: 'name' },
    ])
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [1], sets: [{ column: 'name', value: null }] }],
      deletes: [{ key_values: [3] }],
    })
  })

  it('unstageCells unstages a listed edit and leaves others alone', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'x')
    edit.stageCell(1, 'name', 'y')
    edit.unstageCells([{ row: 0, column: 'name' }])
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [2], sets: [{ column: 'name', value: 'y' }] }],
    })
  })

  it('stageDeletes stages the batch and discards their staged cells', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageDeletes([0, 2])
    // already-deleted rows and repeats stay consistent
    edit.stageDeletes([1, 2])
    expect(edit.pending.value).toEqual({ rows: 3, cells: 0, deleted: 3 })
  })

  it('unstageDeletes returns the listed rows only', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageDeletes([0, 1])
    edit.unstageDeletes([1])
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [1] }] })
  })
})

describe('useTableEdit row delete', () => {
  it('stages a delete keyed by the original PK', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageDelete(1)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1 })
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [2] }] })
  })

  it('discards the row’s staged cells when deleted', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    edit.stageDelete(0)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1 })
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [1] }] })
  })

  it('ignores cell stages on a deleted row', () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    edit.stageCell(0, 'name', 'edited')
    edit.unstageCell(0, 'name')
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1 })
  })

  it('skips deleted rows in a column fill', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    edit.stageDelete(1)
    edit.stageColumn('name', 'x', 3)
    expect(edit.changeSet.value).toEqual({
      updates: [
        { key_values: [1], sets: [{ column: 'name', value: 'x' }] },
        { key_values: [3], sets: [{ column: 'name', value: 'x' }] },
      ],
      deletes: [{ key_values: [2] }],
    })
  })

  it('un-deleting returns the row clean (dropped cells stay dropped)', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    edit.stageDelete(0)
    edit.unstageDelete(0)
    expect(edit.changeSet.value).toBeNull()
    expect(edit.pending.value).toEqual({ rows: 0, cells: 0, deleted: 0 })
  })

  it('survives a delete → un-delete → delete cycle', () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    edit.unstageDelete(0)
    edit.stageDelete(0)
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [1] }] })
  })

  it('reset clears staged deletes', () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    edit.reset()
    expect(edit.changeSet.value).toBeNull()
    expect(edit.deletedRows.value.size).toBe(0)
  })

  it('apply sends updates and deletes in one payload', async () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    edit.stageDelete(1)
    mockedApply.mockResolvedValue(appliedNothing)
    await edit.apply()
    expect(mockedApply.mock.calls.at(-1)?.[0]).toEqual({
      conn_id: 'c',
      query_id: expect.any(String),
      schema: 's',
      table: 't',
      key_columns: ['id'],
      updates: [{ key_values: [1], sets: [{ column: 'name', value: 'edited' }] }],
      deletes: [{ key_values: [2] }],
    })
  })

  it('a delete-only apply omits updates', async () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    mockedApply.mockResolvedValue(appliedNothing)
    await edit.apply()
    const payload = mockedApply.mock.calls.at(-1)?.[0]
    expect(payload?.deletes).toEqual([{ key_values: [1] }])
    expect(payload?.updates).toBeUndefined()
  })

  it('does not call the server with nothing staged', async () => {
    const edit = harness([[1, 'a']])
    mockedApply.mockClear()
    expect(await edit.apply()).toBe(false)
    expect(mockedApply).not.toHaveBeenCalled()
  })

  it('freezes delete staging while an apply is in flight', async () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageDelete(0)
    const slow = held()
    mockedApply.mockReturnValue(slow.promise)
    const running = edit.apply()

    edit.stageDelete(1)
    edit.unstageDelete(0)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1 })

    slow.resolve()
    expect(await running).toBe(true)
  })

  it('keeps staged deletes when the apply fails', async () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    mockedApply.mockRejectedValue(new Error("fk"))
    expect(await edit.apply()).toBe(false)
    expect(edit.applyError.value).toBe('Error: fk')
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1 })
  })
})

describe('useTableEdit apply lifecycle', () => {
  it('freezes staging while an apply is in flight', async () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    const slow = held()
    mockedApply.mockReturnValue(slow.promise)
    const running = edit.apply()

    // The transaction owns the buffer: mid-apply stages must not land
    // (the success-path reset would drop them silently).
    edit.stageCell(0, 'name', 'mid-apply')
    edit.stageColumn('name', 'fill', 2)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0 })

    slow.resolve()
    expect(await running).toBe(true)
    expect(edit.pending.value).toEqual({ rows: 0, cells: 0, deleted: 0 })
  })

  it('cancelApply aborts the run server-side and keeps the buffer', async () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    const slow = held()
    mockedApply.mockReturnValue(slow.promise)
    const running = edit.apply()

    const requestId = (mockedApply.mock.calls.at(-1)?.[0] as { query_id?: string })?.query_id
    expect(requestId).toEqual(expect.any(String))
    expect(mockedApply.mock.calls.at(-1)?.[1]).toEqual({ timeoutMs: 300_000 })
    await edit.cancelApply()
    expect(mockedCancel).toHaveBeenCalledWith(requestId)

    slow.reject(new Error('context canceled'))
    expect(await running).toBe(false)
    expect(edit.applying.value).toBe(false)
    expect(edit.applyError.value).toBe('')
    expect(edit.applyCancelled.value).toBe(true)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0 })
  })
})
