/**
 * Query lifecycle for one table tab: loading, cancellation, the elapsed
 * clock, and the runId guard that keeps a superseded load from writing
 * state owned by a newer one. Pages are position windows (offset ×
 * page size); the effective order keeps the PK tiebreaker so window
 * boundaries stay stable across fetches. The params getter is
 * evaluated per load, so the host's reactive WHERE/order flow in
 * without wiring.
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { RpcError } from '@/api/rpc'
import { isQueryCancelled, rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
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
  // The presence lease of this tab's read queries: the query_id renews
  // while the owning tab lives, and the server reaps the query when
  // renewals stop.
  const lease = useQueryLease()
  // Rows per load follows the settings store (default 1000; the server
  // clamps at MaxPageLimit) — read per load so a change applies to the
  // next fetch without reopening the tab.
  const settings = useSettingsStore()
  // Shallow on purpose: the result is replaced whole and only read for
  // rendering — deep reactivity would proxy every cell (1000 rows × N
  // columns of interception overhead and GC pressure).
  const result = shallowRef<QueryResult | null>(null)
  const loading = ref(false)
  const error = ref('')
  const cancelled = ref(false)
  const elapsedMs = ref(0)
  /** The current page, 1-based. A page is a position window: page N
   *  addresses rows [(N−1)·size, N·size) under the effective order —
   *  that stability is why the PK tiebreaker stays. */
  const page = ref(1)
  /** Forward is possible while a full page arrived — the walk runs on
   *  until a short page ends it. No total is kept: a big table's
   *  COUNT costs seconds and no screen waits on it. */
  const hasNext = computed(() => {
    const current = result.value
    if (!current) return false
    return current.rows.length >= settings.pageSize
  })
  /** Bumped when a replace completes — coordinates into the old rows
   *  (focus, selection) are stale from there on; appends keep them. */
  const pageEpoch = ref(0)
  // Bumped only by a requery (new filter/sort); the grid snaps back to
  // the top-left on this signal, not on dataEpoch — a refetch keeps
  // the scroll.
  const scrollEpoch = ref(0)
  // The in-flight id lets the stop button abort the exact query
  // (query.cancel); empty while idle.
  const queryId = ref('')
  /** The COUNT leg of a jump-to-last-page: it owns the query id (Stop
   *  reaches it) without the load overlay — the grid keeps showing the
   *  current page while the total is being bought. */
  const counting = ref(false)
  // Reset at each query leg's start: a past cancel must not disable
  // the next Stop.
  const cancelRequested = ref(false)
  let timerId: ReturnType<typeof setInterval> | undefined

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
    if (!queryId.value) return
    cancelRequested.value = true
    // Best effort: the exec call itself resolves the UI either way.
    await cancelQuery(queryId.value).catch(() => {})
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

  // runId guards the state against out-of-order completion: a slow
  // load superseded by a newer one must not write results, errors, or
  // tear down the loading state the newer load owns.
  // `requery` tells a window change apart: another page or a new
  // filter/sort snaps the view back to the top (scrollEpoch); a
  // refetch of the same window keeps the scroll and swaps values.
  async function run(request: QueryParams, requery: boolean): Promise<void> {
    const runId = uuid()
    // A load that supersedes an in-flight one abandons its result
    // wholesale — cancel the old id best-effort so the server does not
    // keep running a query nobody will read.
    const supersededId = queryId.value
    if (supersededId) {
      void cancelQuery(supersededId).catch(() => {})
    }
    loading.value = true
    error.value = ''
    cancelled.value = false
    cancelRequested.value = false
    queryId.value = runId
    startElapsed()
    try {
      const data = await lease.run(runId, () => executeQuery({ ...request, query_id: runId }))
      if (queryId.value !== runId) return
      result.value = data
      pageEpoch.value++
      if (requery) scrollEpoch.value++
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
      // A failed load clears the stale page: keeping old rows/stats
      // while the query failed reads as "current data". The rows the
      // edit buffer staged against are gone with the page; bumping the
      // epoch routes the buffer through the same drop-with-notice path
      // a successful load takes. Otherwise the buffer outlives its
      // rows and apply would key on null.
      result.value = null
      pageEpoch.value++
    } finally {
      if (queryId.value === runId) {
        stopElapsed()
        queryId.value = ''
        loading.value = false
      }
    }
  }

  /** Load one page: a requery (another page, a new filter/sort) reads
   *  from its first row; a refetch of the same window keeps the
   *  scroll. The rows arrive without the total — a big table's COUNT
   *  costs seconds and no screen waits on it; a readout that needs
   *  one counts on demand (the export scope). */
  function fetchPage(target: number, requery: boolean): Promise<void> {
    const spec = params()
    page.value = target
    return run(
      {
        conn_id: spec.connectionId,
        schema: spec.schema,
        table: spec.table,
        where: spec.where,
        order: effectiveOrder(),
        page: { offset: (target - 1) * settings.pageSize, limit: settings.pageSize },
      },
      requery,
    )
  }

  /** First (or reset) load — always page one, always from the top. */
  function load(): void {
    fetchPage(1, true)
  }

  /** Jump to another page (a position window under the current
   *  order); no-op while busy, below one, or already there. Without a
   *  total there is no upper bound — a jump past the end lands on an
   *  empty page and walks back. The row order and the column window
   *  survive the flip, so the scroll does too (no requery). */
  function gotoPage(target: number): void {
    const bounded = Math.max(1, target)
    if (loading.value || bounded === page.value) return
    fetchPage(bounded, false)
  }

  /** Jump to the last page: the total is bought with one COUNT, only
   *  when the last page is asked for. The count occupies the query id
   *  — Stop reaches it, and any navigation landing meanwhile (a newer
   *  queryId) discards the jump. */
  async function gotoLastPage(): Promise<void> {
    if (loading.value || queryId.value) return
    const spec = params()
    const countId = uuid()
    queryId.value = countId
    counting.value = true
    cancelRequested.value = false
    try {
      const counted = await lease.run(countId, () =>
        executeQuery({
          conn_id: spec.connectionId,
          schema: spec.schema,
          table: spec.table,
          where: spec.where,
          page: { offset: 0, limit: 1 },
          include_total: true,
          query_id: countId,
        }),
      )
      if (queryId.value !== countId) return // a newer navigation owns the id
      const total = counted.total
      if (total === undefined) return
      const last = Math.max(1, Math.ceil(total / settings.pageSize))
      if (last !== page.value) fetchPage(last, false)
    } catch {
      // a failed or stopped count leaves the page where it is
    } finally {
      counting.value = false
      if (queryId.value === countId) queryId.value = ''
    }
  }

  /** Re-run the current page in place: same window, fresh values,
   *  scroll kept (cached tabs have no implicit refresh — this is the
   *  explicit one). The promise resolves when the page has landed or
   *  failed — an apply's trailing refetch awaits it. */
  function refresh(): Promise<void> {
    return fetchPage(page.value, false)
  }

  return {
    result,
    loading,
    counting,
    error,
    cancelled,
    elapsedMs,
    page,
    hasNext,
    pageEpoch,
    scrollEpoch,
    effectiveOrder,
    load,
    gotoPage,
    gotoLastPage,
    cancelLoad,
    refresh,
  }
}
