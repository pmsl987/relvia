/**
 * Query lifecycle for one table tab: loading, cancellation, the elapsed
 * clock, and the runId guard that keeps a superseded load from writing
 * state owned by a newer one. Rows accumulate across loadMore calls —
 * the first load counts the total, continued loads position by keyset
 * cursor (deep pages cost the same as the first) and fall back to
 * offset windows when no stable cursor exists. The params getter is
 * evaluated per load, so the host's reactive WHERE/order flow in
 * without wiring.
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { RpcError } from '@/api/rpc'
import { isQueryCancelled, rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useSettingsStore } from '@/stores/settings'
import { cancelQuery, executeQuery, type QueryParams, type QueryResult } from '@/api/query'

export interface TableQueryParams {
  connectionId: string
  schema: string
  table: string
  where: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
  /** PK column: the order tiebreaker that makes keyset paging
   *  deterministic; without it continued loads page by offset. */
  primaryKey?: string
}

export function useTableQuery(params: () => TableQueryParams) {
  // Rows per load follows the settings store (default 1000; the server
  // clamps at MaxPageLimit) — read per load so a change applies to the
  // next fetch without reopening the tab.
  const settings = useSettingsStore()
  // Shallow on purpose: the result is replaced whole and only read for
  // rendering — deep reactivity would proxy every cell (1000 rows × N
  // columns of interception overhead and GC pressure).
  const result = shallowRef<QueryResult | null>(null)
  // Two loading kinds with different UI contracts: `loading` replaces
  // the rows (block-and-overlay), `appending` extends them (silent —
  // scrolling must not be interrupted by the next page arriving).
  const loading = ref(false)
  const appending = ref(false)
  const error = ref('')
  const cancelled = ref(false)
  const elapsedMs = ref(0)
  const hasMore = ref(false)
  /** Bumped when a replace completes — coordinates into the old rows
   *  (focus, selection) are stale from there on; appends keep them. */
  const pageEpoch = ref(0)
  // Bumped only by a requery (new filter/sort); the grid snaps back to
  // the top-left on this signal, not on dataEpoch — a refetch keeps
  // the scroll.
  const scrollEpoch = ref(0)
  // The in-flight ids: lets the stop button abort the exact queries
  // (query.cancel) — the data load and its sidecar COUNT each carry
  // one; empty while idle.
  const queryId = ref('')
  const countQueryId = ref('')
  const cancelRequested = ref(false)
  let timerId: ReturnType<typeof setInterval> | undefined
  // Bumped per load(); a count arriving for a superseded load is
  // dropped by comparing serials (queryId is cleared on completion and
  // cannot serve as the guard here).
  let loadSerial = 0

  function startElapsed(): void {
    stopElapsed() // a superseded load leaves the old interval running
    elapsedMs.value = 0
    const startedAt = performance.now()
    timerId = setInterval(() => {
      elapsedMs.value = performance.now() - startedAt
    }, 100)
  }

  function stopElapsed(): void {
    if (timerId !== undefined) clearInterval(timerId)
    timerId = undefined
  }

  onBeforeUnmount(stopElapsed)

  async function cancelLoad(): Promise<void> {
    if (cancelRequested.value) return
    if (!queryId.value && !countQueryId.value) return
    cancelRequested.value = true
    // Best effort: the exec call itself resolves the UI either way.
    for (const id of [queryId.value, countQueryId.value]) {
      if (id) await cancelQuery(id).catch(() => {})
    }
  }

  /** The effective sort: the user's terms with the PK appended as the
   *  tiebreaker (same direction), or PK ascending when unsorted — a
   *  total order is what makes cursor paging deterministic. */
  function effectiveOrder(): { column: string; dir: 'asc' | 'desc' }[] | undefined {
    const { order, primaryKey } = params()
    const terms = order?.length ? [...order] : []
    if (!primaryKey) return terms.length ? terms : undefined
    if (terms.some((term) => term.column === primaryKey)) return terms
    if (!terms.length) return [{ column: primaryKey, dir: 'asc' }]
    terms.push({ column: primaryKey, dir: terms[0].dir })
    return terms
  }

  /** Keyset position after the last delivered row; null when any key
   *  column holds NULL (the row constructor would drop rows) — the
   *  caller falls back to an offset window. */
  function cursorAfterLastPage(order: { column: string; dir: 'asc' | 'desc' }[]): {
    columns: string[]
    values: unknown[]
  } | null {
    const page = result.value
    if (!page || page.rows.length === 0) return null
    const values: unknown[] = order.map((term) => {
      const index = page.columns.findIndex((column) => column.name === term.column)
      return index === -1 ? undefined : page.rows[page.rows.length - 1][index]
    })
    if (values.some((value) => value === null || value === undefined)) return null
    return { columns: order.map((term) => term.column), values }
  }

  // runId guards the state against out-of-order completion: a slow
  // load superseded by a newer one must not write results, errors, or
  // tear down the loading state the newer load owns.
  // `requery` tells a replace apart: a new filter/sort snaps the view
  // back to the top (scrollEpoch); a refetch of the same query keeps
  // the scroll and only swaps the values.
  async function run(request: QueryParams, mode: 'replace' | 'append', requery = true): Promise<void> {
    const runId = uuid()
    const busy = mode === 'replace' ? loading : appending
    busy.value = true
    error.value = ''
    cancelled.value = false
    cancelRequested.value = false
    queryId.value = runId
    startElapsed()
    try {
      const data = await executeQuery({ ...request, query_id: runId })
      if (queryId.value !== runId) return
      if (mode === 'append' && result.value) {
        // The append page carries no count (no include_total) — the
        // first load's total stays the readout for the accumulated set.
        result.value = { ...data, total: result.value.total, rows: [...result.value.rows, ...data.rows] }
      } else {
        result.value = data
        pageEpoch.value++
        if (requery) scrollEpoch.value++
      }
      const total = result.value.total
      hasMore.value = total !== undefined
        ? result.value.rows.length < total
        : data.rows.length === settings.pageSize
    } catch (e) {
      if (queryId.value !== runId) return
      // User-initiated abort is not a failure — a quiet state, not the
      // red error panel. The server-confirmed code covers the aborts
      // the local flag never saw (an external cancel).
      if (cancelRequested.value || isQueryCancelled(e)) {
        cancelled.value = true
      } else {
        error.value = e instanceof RpcError ? rpcErrorMessage(e) : String(e)
      }
      // A failed replace clears the stale page: keeping old rows/stats
      // while the query failed reads as "current data". A failed append
      // keeps them — the loaded prefix is still complete and valid.
      if (mode === 'replace') {
        result.value = null
        // The rows the edit buffer staged against are gone with the
        // page; bumping the epoch routes the buffer through the same
        // drop-with-notice path a successful replace takes. Otherwise
        // the buffer outlives its rows and apply would key on null.
        pageEpoch.value++
      }
    } finally {
      if (queryId.value === runId) {
        stopElapsed()
        queryId.value = ''
        busy.value = false
      } else if (mode === 'append') {
        // A superseded append still clears its own flag: the newer load
        // owns `loading`, but nothing else will ever clear `appending`
        // — left set, loadMore would be blocked for the tab's life.
        busy.value = false
      }
    }
  }

  /** First (or reset) load. `requery` (the default) snaps the view back
   *  to the top — new filters/sorts read from their first row; a
   *  refetch of the same query passes false and keeps the scroll.
   *  The rows arrive without
   *  the total — COUNT(*) on a big table costs seconds and must not
   *  hold the first screen hostage; the count runs alongside and fills
   *  in when it lands. */
  function load(requery = true): void {
    const spec = params()
    const serial = ++loadSerial
    void run(
      {
        conn_id: spec.connectionId,
        schema: spec.schema,
        table: spec.table,
        where: spec.where,
        order: effectiveOrder(),
        page: { offset: 0, limit: settings.pageSize },
      },
      'replace',
      requery,
    )
    void countTotal(serial)
  }

  /** Fetch the total on its own (limit-1 data query carries only the
   *  COUNT) and patch it into the page it belongs to. A superseding
   *  load's serial discards a late arrival. Carries its own query id
   *  so Stop reaches it too — a COUNT on a big table can outlast the
   *  data page. */
  async function countTotal(serial: number): Promise<void> {
    const spec = params()
    const countId = uuid()
    countQueryId.value = countId
    try {
      const counted = await executeQuery({
        conn_id: spec.connectionId,
        schema: spec.schema,
        table: spec.table,
        where: spec.where,
        page: { offset: 0, limit: 1 },
        include_total: true,
        query_id: countId,
      })
      if (serial !== loadSerial || !result.value) return
      if (counted.total !== undefined) {
        result.value = { ...result.value, total: counted.total }
        hasMore.value = result.value.rows.length < counted.total
      }
    } catch {
      // The count is a bonus readout, not a result — stay quiet.
    } finally {
      if (countQueryId.value === countId) countQueryId.value = ''
    }
  }

  /** Continue after the loaded rows; no-op while busy or exhausted. */
  function loadMore(): void {
    if (loading.value || appending.value || !hasMore.value || !result.value) return
    const spec = params()
    const order = effectiveOrder()
    const cursor = order ? cursorAfterLastPage(order) : null
    void run(
      {
        conn_id: spec.connectionId,
        schema: spec.schema,
        table: spec.table,
        where: spec.where,
        order,
        // No stable cursor (no PK, or a NULL in the key columns): page
        // by position instead.
        cursor: cursor ?? undefined,
        page: { offset: cursor ? 0 : result.value.rows.length, limit: settings.pageSize },
      },
      'append',
    )
  }

  /** Re-run the current filter/sort in place: same query, fresh values,
   *  scroll kept (cached tabs have no implicit refresh — this is the
   *  explicit one). */
  function refresh(): void {
    load(false)
  }

  return {
    result,
    loading,
    appending,
    error,
    cancelled,
    elapsedMs,
    hasMore,
    pageEpoch,
    scrollEpoch,
    effectiveOrder,
    load,
    loadMore,
    cancelLoad,
    refresh,
  }
}
