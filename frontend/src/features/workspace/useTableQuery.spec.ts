import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { RpcError } from '@/api/rpc'
import { executeQuery, type QueryResult } from '@/api/query'
import { useTableQuery } from './useTableQuery'

vi.mock('@/api/query', () => ({
  executeQuery: vi.fn(),
  cancelQuery: vi.fn(),
}))

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  rpcErrorMessage: (error: unknown): string => String(error),
  isQueryCancelled: (error: unknown): boolean =>
    (error as { code?: string })?.code === 'query.cancelled',
}))

const mockedExec = vi.mocked(executeQuery)

/** Flush the microtask queue so awaited loads (and the follow-up
 *  count request) settle between asserts. */
const settled = async (): Promise<void> => {
  for (let round = 0; round < 6; round++) await Promise.resolve()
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
    setActivePinia(createPinia()) // useTableQuery reads the settings store
  })

  it('orders by the PK tiebreaker; rows land before the count', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        ['b', 2],
      ]),
    )
    // The count arrives on demand: held back until the assertion below
    // has observed the pre-count state.
    let releaseCount!: (value: QueryResult) => void
    const countHeld = new Promise<QueryResult>((resolve) => (releaseCount = resolve))
    mockedExec.mockImplementationOnce(() => countHeld)
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    // The data request carries no COUNT — a big table's count must not
    // hold the first screen hostage; it arrives as its own request.
    const dataRequest = mockedExec.mock.calls[0][0]
    expect(dataRequest.order).toEqual([{ column: 'id', dir: 'asc' }])
    expect(dataRequest.include_total).toBeUndefined()
    expect(query.result.value?.rows).toHaveLength(2)
    // a partial page reads as "no more" until the count lands
    expect(query.hasMore.value).toBe(false)

    const countRequest = mockedExec.mock.calls[1][0]
    expect(countRequest.page.limit).toBe(1)
    expect(countRequest.include_total).toBe(true)

    releaseCount(page([['a', 1]], 2500))
    await settled()
    expect(query.result.value?.total).toBe(2500)
    expect(query.hasMore.value).toBe(true)
  })

  it('appends the next page with a cursor after the last row', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        ['b', 2],
      ], 2500),
    )
    mockedExec.mockResolvedValueOnce(page([['a', 1]], 2500)) // count
    // append — the real append request carries no include_total, so its
    // response carries no count; the first load's total must survive
    mockedExec.mockResolvedValueOnce(page([['c', 3]]))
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

    const request = mockedExec.mock.calls[2][0]
    // cursor columns follow the effective order (user sort + PK
    // tiebreaker) and values come from the last delivered row
    expect(request.cursor).toEqual({ columns: ['name', 'id'], values: ['b', 2] })
    expect(request.page.offset).toBe(0)
    expect(query.result.value?.rows).toHaveLength(3)
    expect(query.result.value?.total).toBe(2500)
    expect(query.hasMore.value).toBe(true)
  })

  it('falls back to an offset window when no PK or a NULL key value exists', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        [null, 2],
      ]),
    )
    mockedExec.mockResolvedValueOnce(page([['a', 1]], 2500)) // count
    mockedExec.mockResolvedValueOnce(page([['c', 3]])) // append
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
    // rows, so the request pages by offset instead. The loadMore call
    // is the one after the data+count pair of the first load.
    const request = mockedExec.mock.calls[2][0]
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
    // exactly the data request and its count — no append attempt
    expect(mockedExec).toHaveBeenCalledTimes(2)
  })

  it('a superseded append clears its flag — scroll loading survives a refresh mid-append', async () => {
    let releaseAppend!: (value: QueryResult) => void
    const appendHeld = new Promise<QueryResult>((resolve) => (releaseAppend = resolve))
    mockedExec
      .mockResolvedValueOnce(page([['a', 1], ['b', 2]], 2500)) // load #1 data
      .mockResolvedValueOnce(page([['a', 1]], 2500)) // load #1 count
      .mockImplementationOnce(() => appendHeld) // append, held in flight
      .mockResolvedValueOnce(page([['x', 9]], 2500)) // refresh data
      .mockResolvedValue(page([['a', 1]], 2500)) // refresh count + later calls
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    query.loadMore()
    await settled()
    expect(query.appending.value).toBe(true)

    query.refresh() // supersedes the in-flight append
    await settled()

    releaseAppend(page([['c', 3]], 2500)) // the stale append finally lands
    await settled()
    // the regression: the superseded run used to leave appending set,
    // silently blocking every later loadMore for the tab's life
    expect(query.appending.value).toBe(false)
    expect(query.result.value?.rows).toEqual([['x', 9]]) // stale rows discarded

    const callsBefore = mockedExec.mock.calls.length
    query.loadMore()
    await settled()
    expect(mockedExec.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('bumps the scroll reset on a requery, not on a refetch', async () => {
    mockedExec.mockResolvedValue(page([['a', 1]]))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load() // first load: a requery by default
    await settled()
    expect(query.pageEpoch.value).toBe(1)
    expect(query.scrollEpoch.value).toBe(1)

    query.refresh() // same query, fresh values — the scroll keeps
    await settled()
    expect(query.pageEpoch.value).toBe(2)
    expect(query.scrollEpoch.value).toBe(1)

    query.load() // a new filter/sort reads from its first row
    await settled()
    expect(query.pageEpoch.value).toBe(3)
    expect(query.scrollEpoch.value).toBe(2)
  })

  it('bumps the epoch when a replace fails — the edit buffer must not outlive its rows', async () => {
    mockedExec
      .mockRejectedValueOnce(new Error('dial tcp: connection refused')) // data
      .mockResolvedValue(page([['a', 1]], 2500)) // counts land quietly after
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    expect(query.result.value).toBeNull()
    expect(query.error.value).not.toBe('')
    // Without the bump a staged buffer survives with the page gone; apply
    // would then key every change on null and fail the whole transaction.
    expect(query.pageEpoch.value).toBe(1)
  })

  it('treats the server-confirmed cancellation code as the quiet state', async () => {
    // An external cancel (not our Stop button) answers with the
    // query.cancelled code — it must read as cancelled, not as a failure.
    mockedExec
      .mockRejectedValueOnce(new RpcError('query.cancelled')) // data
      .mockResolvedValue(page([['a', 1]], 2500)) // counts land quietly after
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    expect(query.cancelled.value).toBe(true)
    expect(query.error.value).toBe('')
  })
})
