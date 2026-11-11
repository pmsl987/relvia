import { describe, expect, it, vi } from 'vitest'
import { rpc } from '@/api/rpc'
import { cancelQuery } from './tableQuery'
import { useTableEdit } from './useTableEdit'

vi.mock('@/api/rpc', () => ({
  rpc: vi.fn(),
  RpcError: class extends Error {},
}))
vi.mock('./tableQuery', () => ({
  cancelQuery: vi.fn(() => Promise.resolve()),
}))

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  rpcErrorMessage: (error: unknown): string => String(error),
}))

const mockedRpc = vi.mocked(rpc)
const mockedCancel = vi.mocked(cancelQuery)

/** A promise the test settles on its own schedule (a slow apply). */
function held(): {
  promise: Promise<unknown>
  resolve: () => void
  reject: (error: unknown) => void
} {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<unknown>((res, rej) => {
    resolve = () => res(undefined)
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

describe('useTableEdit apply lifecycle', () => {
  it('freezes staging while an apply is in flight', async () => {
    const edit = harness([
      [1, 'a'],
      [2, 'b'],
    ])
    edit.stageCell(0, 'name', 'edited')
    const slow = held()
    mockedRpc.mockReturnValue(slow.promise)
    const running = edit.apply()

    // The transaction owns the buffer: mid-apply stages must not land
    // (the success-path reset would drop them silently).
    edit.stageCell(0, 'name', 'mid-apply')
    edit.stageColumn('name', 'fill', 2)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1 })

    slow.resolve()
    expect(await running).toBe(true)
    expect(edit.pending.value).toEqual({ rows: 0, cells: 0 })
  })

  it('cancelApply aborts the run server-side and keeps the buffer', async () => {
    const edit = harness([[1, 'a']])
    edit.stageCell(0, 'name', 'edited')
    const slow = held()
    mockedRpc.mockReturnValue(slow.promise)
    const running = edit.apply()

    const requestId = (mockedRpc.mock.calls.at(-1)?.[1] as { query_id?: string })?.query_id
    expect(requestId).toEqual(expect.any(String))
    expect(mockedRpc.mock.calls.at(-1)?.[2]).toEqual({ timeoutMs: 300_000 })
    await edit.cancelApply()
    expect(mockedCancel).toHaveBeenCalledWith(requestId)

    slow.reject(new Error('context canceled'))
    expect(await running).toBe(false)
    expect(edit.applying.value).toBe(false)
    expect(edit.applyError.value).toBe('')
    expect(edit.applyCancelled.value).toBe(true)
    expect(edit.pending.value).toEqual({ rows: 1, cells: 1 })
  })
})
