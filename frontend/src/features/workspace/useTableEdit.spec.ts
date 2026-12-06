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
  rpcErrorMessage: (error: unknown): string => String(error),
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
    primaryKeys: ['id'],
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

describe('useTableEdit stageCells column batch', () => {
  /** The staging call a pick's committed fill makes: one value across
   *  the loaded rows of a column, one batch. */
  function fillColumn(edit: ReturnType<typeof useTableEdit>, value: unknown, rows: number): void {
    edit.stageCells(Array.from({ length: rows }, (_, row) => ({ row, column: 'name', value })))
  }

  it('stages every row of the range in one batch', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    fillColumn(edit, 'x', 3)
    expect(edit.pending.value).toEqual({ rows: 3, cells: 3, deleted: 0, inserted: 0 })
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
    fillColumn(edit, 'x', 2)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0, inserted: 0 })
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
    fillColumn(edit, 'x', 2)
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
    fillColumn(edit, 'a', 2)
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
      primaryKeys: ['id'],
      original: (row, column) =>
        row === 0 ? (column === 'id' ? 1 : column === 'name' ? 'a' : 'note-1') : null,
    }))
    wide.stageCell(0, 'note', 'changed')
    fillColumn(wide, 'x', 1)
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

  it('bulkScale sums written cells, inserted rows, and deleted rows', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'new')
    edit.stageDelete(2)
    // 1 insert row + 1 deleted row, no cells yet
    expect(edit.bulkScale.value).toBe(2)
    edit.stageCells([
      { row: 0, column: 'name', value: 'x' },
      { row: 1, column: 'name', value: 'y' },
    ])
    // 2 modified cells + 1 insert row + 1 deleted row
    expect(edit.bulkScale.value).toBe(4)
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
    expect(edit.pending.value).toEqual({ rows: 3, cells: 0, deleted: 3, inserted: 0 })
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
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1, inserted: 0 })
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [2] }] })
  })

  it('dropEdits keeps insert rows alive across a replacing load', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'typed')
    const dropped = edit.dropEdits()
    expect(dropped).toBe(1)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 0, inserted: 1 })
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: 'typed' }] }],
    })
  })

  it('dropEdits keeps a mixed gesture’s insert-side ops', () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    edit.runGesture(() => {
      edit.stageCell(0, 'name', 'x') // coordinate op
      edit.stageInsertCell(id, 'name', 'typed') // identity op, same action
    })
    expect(edit.dropEdits()).toBe(1)
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: 'typed' }] }],
    })
  })

  it('dropEdits keeps a mixed delete gesture’s insert removal', () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'typed')
    edit.runGesture(() => {
      edit.stageDelete(0) // coordinate op
      edit.removeInsert(id) // identity op, same action
    })
    expect(edit.dropEdits()).toBe(1)
    expect(edit.changeSet.value).toBeNull()
    expect(edit.inserts.value).toHaveLength(0) // the removal must not bring it back
  })

  it('discards the row’s staged cells when deleted', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    edit.stageDelete(0)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1, inserted: 0 })
    expect(edit.changeSet.value).toEqual({ deletes: [{ key_values: [1] }] })
  })

  it('ignores cell stages on a deleted row', () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    edit.stageCell(0, 'name', 'edited')
    edit.unstageCell(0, 'name')
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1, inserted: 0 })
  })

  it('skips deleted rows in a column fill', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ])
    edit.stageDelete(1)
    edit.stageCells([0, 1, 2].map((row) => ({ row, column: 'name', value: 'x' })))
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
    expect(edit.pending.value).toEqual({ rows: 0, cells: 0, deleted: 0, inserted: 0 })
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
      batch_id: expect.any(String),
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
    expect(await edit.apply()).toBeNull()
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
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1, inserted: 0 })

    slow.resolve()
    expect(await running).not.toBeNull()
  })

  it('keeps staged deletes when the apply fails', async () => {
    const edit = harness([[1, 'a']])
    edit.stageDelete(0)
    mockedApply.mockRejectedValue(new Error("fk"))
    expect(await edit.apply()).toBeNull()
    expect(edit.applyError.value).toBe('Error: fk')
    expect(edit.pending.value).toEqual({ rows: 1, cells: 0, deleted: 1, inserted: 0 })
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

    // The transaction owns the buffer: mid-apply stages must not go
    // through (the success-path reset would drop them silently).
    edit.stageCell(0, 'name', 'mid-apply')
    edit.stageCells([{ row: 1, column: 'name', value: 'fill' }])
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0, inserted: 0 })

    slow.resolve()
    expect(await running).not.toBeNull()
    // The buffer survives the round trip; the caller clears it once
    // its refetch has finished.
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0, inserted: 0 })
    edit.reset()
    expect(edit.pending.value.rows).toBe(0)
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
    expect(await running).toBeNull()
    expect(edit.applying.value).toBe(false)
    expect(edit.applyError.value).toBe('')
    expect(edit.applyCancelled.value).toBe(true)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1, deleted: 0, inserted: 0 })
  })
})

describe('useTableEdit insert rows', () => {
  it('an empty insert row enters the change set as a defaults insert; typing stages cell by cell', () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] })
    edit.stageInsertCell(id, 'name', 'new')
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: 'new' }] }],
    })
    edit.stageInsertCell(id, 'qty', 'x') // no such column in originals — ids are opaque strings
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: 'new' }, { column: 'qty', value: 'x' }] }],
    })
  })

  it('an empty string stages a real empty value; only unstageInsertCell reverts', () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', '')
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: '' }] }],
    })
    edit.unstageInsertCell(id, 'name')
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] })
    edit.stageInsertCell(id, 'name', null)
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: null }] }],
    })
  })

  it('columnPending counts insert cells too, and unstageColumn clears both channels', () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'new')
    expect(edit.columnPending('name')).toBe(2)
    edit.unstageColumn('name')
    expect(edit.columnPending('name')).toBe(0)
    expect(edit.buffer.value.size).toBe(0)
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] })
  })

  it('removeInsert drops the row and its cells; unstageInsertCell reverts one cell', () => {
    const edit = harness([[1, 'a']])
    const first = edit.addInsert()
    const second = edit.addInsert()
    edit.stageInsertCell(first, 'name', 'one')
    edit.stageInsertCell(second, 'name', 'two')
    edit.unstageInsertCell(second, 'name')
    expect(edit.pending.value.inserted).toBe(2)
    edit.removeInsert(first)
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] })
  })

  it('the buffer grows without a row cap — a big paste stages whole, one atomic apply', () => {
    const edit = harness([[1, 'a']])
    for (let i = 0; i < 100; i++) expect(edit.addInsert()).not.toBe('')
    expect(edit.inserts.value).toHaveLength(100)
  })

  it('pending counts every staged insert row, and apply carries the batch id', async () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'typed')
    edit.addInsert() // an empty row — a defaults insert, counted as-is
    expect(edit.pending.value).toEqual({ rows: 2, cells: 0, deleted: 0, inserted: 2 })
    mockedApply.mockResolvedValue(appliedNothing)
    await edit.apply()
    expect(mockedApply).toHaveBeenCalledWith(
      expect.objectContaining({
        batch_id: expect.any(String),
        inserts: [
          { values: [{ column: 'name', value: 'typed' }] },
          { values: [] },
        ],
      }),
      expect.anything(),
    )
    // The buffer survives the round trip — the caller clears it after
    // its refetch finishes, so the grid never flashes back mid-reload.
    expect(edit.inserts.value).toHaveLength(2)
    edit.reset()
    expect(edit.inserts.value).toHaveLength(0)
  })

  it('one batch: updates and insert rows commit together', async () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'typed')
    mockedApply.mockResolvedValue(appliedNothing)
    await edit.apply()
    const payload = mockedApply.mock.calls.at(-1)?.[0]
    expect(payload?.updates).toBeDefined()
    expect(payload?.inserts).toBeDefined()
    expect(edit.inserts.value).toHaveLength(1) // survives until the caller's refetch clears
    expect(edit.pending.value.rows).toBe(2)
    edit.reset()
    expect(edit.pending.value.rows).toBe(0)
  })
})

describe('useTableEdit undo and gestures', () => {
  it('undo pops the last gesture — two solo stages take two undos', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'x')
    edit.stageCell(1, 'name', 'y')
    expect(edit.canUndo.value).toBe(true)
    edit.undo()
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [1], sets: [{ column: 'name', value: 'x' }] }],
    })
    edit.undo()
    expect(edit.changeSet.value).toBeNull()
    expect(edit.canUndo.value).toBe(false)
    edit.undo() // an empty log pops nothing
    expect(edit.canUndo.value).toBe(false)
  })

  it('a gesture wraps its verbs into one action — a growing paste undoes whole', () => {
    const edit = harness([[1, 'a']])
    edit.runGesture(() => {
      const first = edit.addInsert()
      const second = edit.addInsert()
      edit.stageInsertCell(first, 'name', 'one')
      edit.stageInsertCell(second, 'name', 'two')
    })
    expect(edit.pending.value).toEqual({ rows: 2, cells: 0, deleted: 0, inserted: 2 })
    edit.undo()
    expect(edit.inserts.value).toHaveLength(0)
    expect(edit.changeSet.value).toBeNull()
  })

  it('mid-gesture guards read the would-be view: a grown row takes its cells', () => {
    const edit = harness([[1, 'a']])
    edit.runGesture(() => {
      const id = edit.addInsert()
      edit.stageInsertCell(id, 'name', 'typed')
      edit.unstageInsertCell(id, 'name')
    })
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] }) // staged and reverted inside the gesture
    expect(edit.inserts.value).toHaveLength(1) // the row itself stays
  })

  it('undo stands down while an apply runs, and rotates the batch id after one', async () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'x')
    const slow = held()
    mockedApply.mockReturnValue(slow.promise)
    const running = edit.apply()
    edit.undo()
    expect(edit.pending.value.rows).toBe(1) // the transaction owns the log
    slow.resolve()
    await running
    const first = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    edit.undo()
    edit.stageCell(0, 'name', 'y')
    await edit.apply()
    const next = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    expect(next.batch_id).not.toBe(first.batch_id)
  })
  it('redo re-applies the undone gesture; new content clears the redo side', () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'x')
    edit.undo()
    expect(edit.canRedo.value).toBe(true)
    edit.redo()
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [1], sets: [{ column: 'name', value: 'x' }] }],
    })
    expect(edit.canRedo.value).toBe(false)
    edit.undo()
    edit.stageCell(1, 'name', 'y') // new content clears the redo side
    expect(edit.canRedo.value).toBe(false)
    edit.redo() // nothing to redo
    expect(edit.changeSet.value).toEqual({
      updates: [{ key_values: [2], sets: [{ column: 'name', value: 'y' }] }],
    })
  })

  it('dropEdits counts the staging as the outgoing page held it', () => {
    const page = [[1, 'a']]
    const edit = harness(page)
    edit.stageCell(0, 'name', 'x')
    page[0]?.splice(1, 1, 'x') // the replacing load happens before the epoch drop
    expect(edit.dropEdits()).toBe(1)
    expect(edit.changeSet.value).toBeNull()
  })

  it('restaging the same insert value is no gesture; unstaging freezes mid-apply', async () => {
    const edit = harness([[1, 'a']])
    const id = edit.addInsert()
    edit.stageInsertCell(id, 'name', 'one')
    edit.stageInsertCell(id, 'name', 'one') // same value: no second gesture
    edit.undo()
    expect(edit.changeSet.value).toEqual({ inserts: [{ values: [] }] }) // one undo clears the cell, the empty row remains
    expect(edit.inserts.value).toHaveLength(1) // the row stays

    edit.stageInsertCell(id, 'name', 'two')
    const slow = held()
    mockedApply.mockReturnValue(slow.promise)
    const running = edit.apply()
    edit.unstageInsertCell(id, 'name') // the transaction owns the log
    expect(edit.changeSet.value).toEqual({
      inserts: [{ values: [{ column: 'name', value: 'two' }] }],
    })
    slow.resolve()
    await running
  })
})

describe('useTableEdit idempotency batch id', () => {
  it('a retry of unchanged content reuses the batch id; editing the buffer rotates it', async () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'x')
    mockedApply.mockRejectedValueOnce(new Error('boom'))
    await edit.apply()

    // Same content retried: the batch id (query_id) survives the failure.
    const first = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    mockedApply.mockResolvedValue(appliedNothing)
    await edit.apply()
    const retry = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    expect(retry.batch_id).toBe(first.batch_id)

    // Content changed: the next apply is a different batch.
    edit.stageCell(0, 'name', 'y')
    await edit.apply()
    const next = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    expect(next.batch_id).not.toBe(first.batch_id)

    // A fresh stage after a committed apply starts from a new id too.
    const committed = next.batch_id
    edit.stageCell(0, 'name', 'z')
    await edit.apply()
    const after = mockedApply.mock.calls.at(-1)?.[0] as { batch_id?: string }
    expect(after.batch_id).not.toBe(committed)
  })
})
