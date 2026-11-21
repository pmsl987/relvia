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
  const loading = ref(false)
  const error = ref('')
  const cancelled = ref(false)
  const elapsedMs = ref(0)
  /** The current page, 1-based. A page is a position window: page N
   *  addresses rows [(N−1)·size, N·size) under the effective order —
   *  that stability is why the PK tiebreaker stays. */
  const page = ref(1)
  /** Pages known from the total; 0 while the count has not landed. */
  const totalPages = computed(() => {
    const total = result.value?.total
    return total === undefined ? 0 : Math.max(1, Math.ceil(total / settings.pageSize))
  })
  /** Forward is possible while a full page arrived without a total yet
   *  (walk on until a short page), or the known total reaches past
   *  the current page. */
  const hasNext = computed(() => {
    const current = result.value
    if (!current) return false
    if (totalPages.value === 0) return current.rows.length >= settings.pageSize
    return page.value < totalPages.value
  })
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

  // runId guards the state against out-of-order completion: a slow
  // load superseded by a newer one must not write results, errors, or
  // tear down the loading state the newer load owns.
  // `requery` tells a window change apart: another page or a new
  // filter/sort snaps the view back to the top (scrollEpoch); a
  // refetch of the same window keeps the scroll and swaps values.
  async function run(request: QueryParams, requery: boolean): Promise<void> {
    const runId = uuid()
    loading.value = true
    error.value = ''
    cancelled.value = false
    cancelRequested.value = false
    queryId.value = runId
    startElapsed()
    try {
      const data = await executeQuery({ ...request, query_id: runId })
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
   *  scroll. The rows arrive without the total — COUNT(*) on a big
   *  table costs seconds and must not hold the first screen hostage;
   *  the count runs alongside page one and fills in when it lands. */
  function fetchPage(target: number, requery: boolean): void {
    const spec = params()
    const serial = ++loadSerial
    page.value = target
    void run(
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
    // First loads and refreshes recount (apply changed the row count);
    // a page flip does not — the total belongs to the query, not the
    // window.
    if (target === 1 || !requery) void countTotal(serial)
  }

  /** First (or reset) load — always page one, always from the top. */
  function load(): void {
    fetchPage(1, true)
  }

  /** Jump to another page (a position window under the current
   *  order); no-op while busy, out of range, or already there. */
  function gotoPage(target: number): void {
    const bounded = Math.max(1, totalPages.value > 0 ? Math.min(target, totalPages.value) : target)
    if (loading.value || bounded === page.value) return
    fetchPage(bounded, true)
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
      }
    } catch {
      // The count is a bonus readout, not a result — stay quiet.
    } finally {
      if (countQueryId.value === countId) countQueryId.value = ''
    }
  }

  /** Re-run the current page in place: same window, fresh values,
   *  scroll kept (cached tabs have no implicit refresh — this is the
   *  explicit one). */
  function refresh(): void {
    fetchPage(page.value, false)
  }

  return {
    result,
    loading,
    error,
    cancelled,
    elapsedMs,
    page,
    totalPages,
    hasNext,
    pageEpoch,
    scrollEpoch,
    effectiveOrder,
    load,
    gotoPage,
    cancelLoad,
    refresh,
  }
}
