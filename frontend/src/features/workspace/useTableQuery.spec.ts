import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { RpcError } from '@/api/rpc'
import { cancelQuery, executeQuery, type QueryResult } from '@/api/query'
import { useSettingsStore } from '@/stores/settings'
import { useTableQuery } from './useTableQuery'

vi.mock('@/api/query', () => ({
  executeQuery: vi.fn(),
  cancelQuery: vi.fn(async () => ({})),
}))

// Keeps the browser-only i18n module out of the node test environment.
vi.mock('@/lib/errors', () => ({
  rpcErrorMessage: (error: unknown): string => String(error),
  isQueryCancelled: (error: unknown): boolean =>
    (error as { code?: string })?.code === 'query.cancelled',
}))

const mockedExec = vi.mocked(executeQuery)
const mockedCancel = vi.mocked(cancelQuery)

/** Flush the microtask queue so awaited loads settle between asserts. */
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

// The paging contract: a page is a position window under the
// effective order (the PK tiebreaker keeps window boundaries stable);
// flips replace, refreshes refetch the same window. No total is kept —
// forward walks until a short page ends it.
describe('useTableQuery paging', () => {
  beforeEach(() => {
    mockedExec.mockReset()
    setActivePinia(createPinia()) // useTableQuery reads the settings store
  })

  it('orders by the PK tiebreaker; the page is the only request', async () => {
    mockedExec.mockResolvedValueOnce(
      page([
        ['a', 1],
        ['b', 2],
      ]),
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

    // The data request carries no COUNT — a big table's count costs
    // seconds and no screen waits on it; no sidecar request follows.
    const dataRequest = mockedExec.mock.calls[0][0]
    expect(dataRequest.order).toEqual([{ column: 'id', dir: 'asc' }])
    expect(dataRequest.include_total).toBeUndefined()
    expect(query.result.value?.rows).toHaveLength(2)
    // a partial page reads as "the end"
    expect(query.hasNext.value).toBe(false)
    expect(mockedExec.mock.calls).toHaveLength(1)
  })

  it('a page flip requests the next offset window and replaces', async () => {
    mockedExec.mockResolvedValueOnce(page([['a', 1], ['b', 2]]))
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
    query.gotoPage(2)
    await settled()

    const request = mockedExec.mock.calls[1][0]
    expect(request.cursor).toBeUndefined()
    expect(request.page.offset).toBe(1000)
    expect(query.page.value).toBe(2)
    expect(query.result.value?.rows).toEqual([['c', 3]]) // replaced, not concatenated
  })

  it('a jump without a total is unbounded; the current page is a no-op', async () => {
    mockedExec.mockResolvedValue(page([['a', 1]]))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    query.gotoPage(99)
    await settled()
    // No upper bound exists without a total — the jump fetches page 99
    // and an empty page reads as the end.
    expect(mockedExec.mock.calls[1][0].page.offset).toBe(98_000)
    expect(query.page.value).toBe(99)

    const calls = mockedExec.mock.calls.length
    query.gotoPage(99)
    await settled()
    expect(mockedExec.mock.calls.length).toBe(calls) // already there
  })

  it('forward stays open until a short page arrives', async () => {
    useSettingsStore().setPageSize(200)
    const full = page(Array.from({ length: 200 }, (_, index) => [`r${index}`, index]))
    mockedExec.mockResolvedValueOnce(full).mockResolvedValueOnce(page([['c', 3]])) // page 2: short
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    expect(query.hasNext.value).toBe(true) // a full page

    query.gotoPage(2)
    await settled()
    expect(query.hasNext.value).toBe(false) // a short page is the end
  })

  it('a page flip keeps the scroll (no requery); a refresh keeps it too', async () => {
    mockedExec.mockResolvedValueOnce(page([['a', 1], ['b', 2]]))
    mockedExec.mockResolvedValueOnce(page([['c', 3]]))
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    expect(query.scrollEpoch.value).toBe(1) // the initial load snaps to the top

    query.gotoPage(2)
    await settled()
    // The row order and the column window survive the flip — the
    // viewport must not snap back to the top-left.
    expect(query.pageEpoch.value).toBe(2)
    expect(query.scrollEpoch.value).toBe(1)

    query.refresh()
    await settled()
    expect(query.scrollEpoch.value).toBe(1) // same window, scroll kept
  })

  it('the last-page verb buys the total with one count, then jumps', async () => {
    mockedExec
      .mockResolvedValueOnce(page([['a', 1]])) // page 1
      .mockResolvedValueOnce(page([['a', 1]], 2500)) // the count
      .mockResolvedValueOnce(page([['z', 26]])) // the last page
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    query.gotoLastPage()
    await settled()
    const countRequest = mockedExec.mock.calls[1][0]
    expect(countRequest.include_total).toBe(true)
    expect(countRequest.page.limit).toBe(1)
    // 2500 rows at 1000 per page → page 3
    expect(mockedExec.mock.calls[2][0].page.offset).toBe(2000)
    expect(query.page.value).toBe(3)

    // already there: a second click counts again but does not re-fetch
    const calls = mockedExec.mock.calls.length
    query.gotoLastPage()
    await settled()
    expect(mockedExec.mock.calls.length).toBe(calls + 1)
    expect(mockedExec.mock.calls[calls][0].include_total).toBe(true)
  })

  it('a navigation landing during the last-page count discards the jump', async () => {
    let releaseCount!: (value: QueryResult) => void
    const countHeld = new Promise<QueryResult>((resolve) => (releaseCount = resolve))
    mockedExec
      .mockResolvedValueOnce(page([['a', 1]])) // page 1
      .mockImplementationOnce(() => countHeld) // the count, held in flight
      .mockResolvedValue(page([['b', 2]])) // the manual flip to page 2
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    query.gotoLastPage()
    await settled()
    query.gotoPage(2) // the user flips while the count is in flight
    await settled()

    releaseCount(page([['a', 1]], 5000))
    await settled()
    // the stale count's jump is discarded — the user's page stands
    expect(query.page.value).toBe(2)
    expect(mockedExec.mock.calls).toHaveLength(3)
  })

  it('a superseded load discards its rows — the newer window wins', async () => {
    let releaseSlow!: (value: QueryResult) => void
    const slowHeld = new Promise<QueryResult>((resolve) => (releaseSlow = resolve))
    mockedExec
      .mockImplementationOnce(() => slowHeld) // page 1, held in flight
      .mockResolvedValue(page([['x', 9]])) // page 2 + later
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    query.load() // a new filter re-runs from page one, superseding the slow load
    await settled()

    releaseSlow(page([['stale', 0]]))
    await settled()
    expect(query.result.value?.rows).toEqual([['x', 9]]) // stale rows discarded
    expect(query.loading.value).toBe(false)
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
    mockedExec.mockRejectedValueOnce(new Error('dial tcp: connection refused'))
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
    mockedExec.mockRejectedValueOnce(new RpcError('query.cancelled'))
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

// The Stop flag guards one leg: a cancel in a past leg must not
// swallow the next leg's Stop — the count leg owns the query id
// without going through run().
describe('useTableQuery cancellation', () => {
  beforeEach(() => {
    mockedExec.mockReset()
    mockedCancel.mockClear()
    setActivePinia(createPinia())
  })

  it('a stop in a past leg leaves the next leg cancellable', async () => {
    let rejectLoad!: (reason?: unknown) => void
    const loadHeld = new Promise<QueryResult>((_resolve, reject) => (rejectLoad = reject))
    mockedExec.mockImplementationOnce(() => loadHeld)
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()

    void query.cancelLoad()
    rejectLoad(new RpcError('query.cancelled'))
    await settled()
    expect(query.cancelled.value).toBe(true)
    expect(mockedCancel).toHaveBeenCalledTimes(1)

    // The count leg owns the query id without going through run() —
    // the past Stop must not swallow this leg's Stop.
    let rejectCount!: (reason?: unknown) => void
    const countHeld = new Promise<QueryResult>((_resolve, reject) => (rejectCount = reject))
    mockedExec.mockImplementationOnce(() => countHeld)
    query.gotoLastPage()
    await settled()
    void query.cancelLoad()
    expect(mockedCancel).toHaveBeenCalledTimes(2)
    rejectCount(new RpcError('query.cancelled'))
    await settled()
    expect(query.counting.value).toBe(false)
  })
})
