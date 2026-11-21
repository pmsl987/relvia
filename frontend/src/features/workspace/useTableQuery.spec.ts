import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { RpcError } from '@/api/rpc'
import { executeQuery, type QueryResult } from '@/api/query'
import { useSettingsStore } from '@/stores/settings'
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

// The paging contract: a page is a position window under the
// effective order (the PK tiebreaker keeps window boundaries stable);
// flips replace, refreshes refetch the same window.
describe('useTableQuery paging', () => {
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
    // a partial page reads as "the end" until the count lands
    expect(query.hasNext.value).toBe(false)
    expect(query.totalPages.value).toBe(0)

    const countRequest = mockedExec.mock.calls[1][0]
    expect(countRequest.page.limit).toBe(1)
    expect(countRequest.include_total).toBe(true)

    releaseCount(page([['a', 1]], 2500))
    await settled()
    expect(query.result.value?.total).toBe(2500)
    expect(query.totalPages.value).toBe(3) // default page size 1000
    expect(query.hasNext.value).toBe(true)
  })

  it('a page flip requests the next offset window and replaces', async () => {
    mockedExec.mockResolvedValueOnce(page([['a', 1], ['b', 2]], 2500))
    mockedExec.mockResolvedValueOnce(page([['a', 1]], 2500)) // count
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
    query.gotoPage(2)
    await settled()

    const request = mockedExec.mock.calls[2][0]
    expect(request.cursor).toBeUndefined()
    expect(request.page.offset).toBe(1000)
    expect(query.page.value).toBe(2)
    expect(query.result.value?.rows).toEqual([['c', 3]]) // replaced, not concatenated
  })

  it('a jump clamps to the known pages; the current page is a no-op', async () => {
    mockedExec.mockResolvedValue(page([['a', 1]], 2500))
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
    // 2500 rows over 1000-per-page = 3 pages — the jump lands on page 3
    expect(mockedExec.mock.calls[2][0].page.offset).toBe(2000)
    expect(query.page.value).toBe(3)

    const calls = mockedExec.mock.calls.length
    query.gotoPage(3)
    await settled()
    expect(mockedExec.mock.calls.length).toBe(calls) // already there
  })

  it('without a total, forward stays open until a short page arrives', async () => {
    useSettingsStore().setPageSize(200)
    const full = page(Array.from({ length: 200 }, (_, index) => [`r${index}`, index]))
    mockedExec
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce(page([['a', 1]])) // count lands without a total
      .mockResolvedValueOnce(page([['c', 3]])) // page 2: short
    const query = useTableQuery(() => ({
      connectionId: 'c',
      schema: 's',
      table: 't',
      where: '',
      primaryKey: 'id',
    }))
    query.load()
    await settled()
    expect(query.hasNext.value).toBe(true) // a full page, total unknown

    query.gotoPage(2)
    await settled()
    expect(query.hasNext.value).toBe(false) // a short page is the end
  })

  it('a superseded load discards its rows — the newer window wins', async () => {
    let releaseSlow!: (value: QueryResult) => void
    const slowHeld = new Promise<QueryResult>((resolve) => (releaseSlow = resolve))
    mockedExec
      .mockImplementationOnce(() => slowHeld) // page 1, held in flight
      .mockResolvedValueOnce(page([['a', 1]], 2500)) // count
      .mockResolvedValue(page([['x', 9]], 2500)) // page 2 + later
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

    releaseSlow(page([['stale', 0]], 2500))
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
