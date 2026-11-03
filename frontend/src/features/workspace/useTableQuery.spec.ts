import { beforeEach, describe, expect, it, vi } from 'vitest'
import { executeQuery, type QueryResult } from './tableQuery'
import { useTableQuery } from './useTableQuery'

vi.mock('./tableQuery', () => ({
  executeQuery: vi.fn(),
  cancelQuery: vi.fn(),
}))

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  rpcErrorMessage: (error: unknown): string => String(error),
}))

const mockedExec = vi.mocked(executeQuery)

/** Flush the microtask queue so awaited loads settle between asserts. */
const settled = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

function page(rows: unknown[][], total?: number): QueryResult {
  return {
    columns: [
      { name: 'name', type: 'VARCHAR', nullable: true },
      { name: 'id', type: 'INT', nullable: false },
    ],
    rows,
    ...(total !== undefined ? { total } : {}),
    page: { offset: 0, limit: rows.length },
    elapsed_ms: 1,
  }
}

// The continuous-scroll contract: the first load replaces and counts
// the total; continued loads append, positioned by a keyset cursor when
// the order is total (PK tiebreaker) and by offset when it is not.
describe('useTableQuery continuous loading', () => {
  beforeEach(() => {
    mockedExec.mockReset()
  })

  it('orders by the PK tiebreaker and replaces on the first load', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        ['b', 2],
      ], 2500),
    )
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    const request = mockedExec.mock.calls[0][0]
    expect(request.order).toEqual([{ column: 'id', dir: 'asc' }])
    expect(request.include_total).toBe(true)
    expect(query.result.value?.rows).toHaveLength(2)
    expect(query.hasMore.value).toBe(true)
  })

  it('appends the next page with a cursor after the last row', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        ['b', 2],
      ], 2500),
    )
    mockedExec.mockResolvedValueOnce(page([['c', 3]], 2500))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      order: [{ column: 'name', dir: 'desc' }],
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    query.loadMore()
    await settled()

    const request = mockedExec.mock.calls[1][0]
    // cursor columns follow the effective order (user sort + PK
    // tiebreaker) and values come from the last delivered row
    expect(request.cursor).toEqual({ columns: ['name', 'id'], values: ['b', 2] })
    expect(request.page.offset).toBe(0)
    expect(query.result.value?.rows).toHaveLength(3)
    expect(query.hasMore.value).toBe(true)
  })

  it('falls back to an offset window when no PK or a NULL key value exists', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        [null, 2],
      ], 2500),
    )
    mockedExec.mockResolvedValueOnce(page([['c', 3]], 2500))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      order: [{ column: 'name', dir: 'asc' }],
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    query.loadMore()
    await settled()

    // 'name' is NULL in the last row — the row constructor would drop
    // rows, so the request pages by offset instead
    const request = mockedExec.mock.calls[1][0]
    expect(request.cursor).toBeUndefined()
    expect(request.page.offset).toBe(2)
  })

  it('stops appending once the total is loaded', async () => {
    mockedExec.mockResolvedValueOnce(page([['a', 1]], 1))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    expect(query.hasMore.value).toBe(false)

    query.loadMore()
    await settled()
    expect(mockedExec).toHaveBeenCalledTimes(1)
  })
})
