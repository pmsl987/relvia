/**
 * Query lifecycle for one table tab: loading, cancellation, the elapsed
 * clock, and the runId guard that keeps a superseded load from writing
 * state owned by a newer one. The params getter is evaluated per load,
 * so the host's reactive WHERE/order flow in without wiring.
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { cancelQuery, executeQuery, type QueryResult } from './tableQuery'

export interface QueryParams {
  connectionId: string
  schema: string
  table: string
  where: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
}

/** Navicat-convention page: 1000 rows per load. The server clamps at
 *  MaxPageLimit (1000). */
export const PAGE_SIZE = 1000

export function useTableQuery(params: () => QueryParams) {
  // Shallow on purpose: the result is replaced whole and only read for
  // rendering — deep reactivity would proxy every cell (1000 rows × N
  // columns of interception overhead and GC pressure).
  const result = shallowRef<QueryResult | null>(null)
  const loading = ref(false)
  const error = ref('')
  const cancelled = ref(false)
  const elapsedMs = ref(0)
  // The in-flight id: lets the stop button abort the exact query
  // (query.cancel); empty while idle.
  const queryId = ref('')
  const cancelRequested = ref(false)
  let timerId: number | undefined

  function startElapsed(): void {
    stopElapsed() // a superseded load leaves the old interval running
    elapsedMs.value = 0
    const startedAt = performance.now()
    timerId = window.setInterval(() => {
      elapsedMs.value = performance.now() - startedAt
    }, 100)
  }

  function stopElapsed(): void {
    if (timerId !== undefined) window.clearInterval(timerId)
    timerId = undefined
  }

  onBeforeUnmount(stopElapsed)

  async function cancelLoad(): Promise<void> {
    if (!queryId.value || cancelRequested.value) return
    cancelRequested.value = true
    // Best effort: the exec call itself resolves the UI either way.
    await cancelQuery(queryId.value).catch(() => {})
  }

  async function load(pageOffset = 0): Promise<void> {
    // runId guards the state against out-of-order completion: a slow
    // load superseded by a newer one must not write results, errors, or
    // tear down the loading state the newer load owns.
    const runId = crypto.randomUUID()
    loading.value = true
    error.value = ''
    cancelled.value = false
    cancelRequested.value = false
    queryId.value = runId
    startElapsed()
    try {
      const spec = params()
      const data = await executeQuery({
        conn_id: spec.connectionId,
        schema: spec.schema,
        table: spec.table,
        where: spec.where,
        order: spec.order,
        page: { offset: pageOffset, limit: PAGE_SIZE },
        include_total: pageOffset === 0,
        query_id: runId,
      })
      if (queryId.value !== runId) return
      result.value = data
    } catch (e) {
      if (queryId.value !== runId) return
      // User-initiated abort is not a failure — a quiet state, not the
      // red error panel.
      if (cancelRequested.value) {
        cancelled.value = true
      } else {
        error.value = e instanceof RpcError ? rpcErrorMessage(e) : String(e)
      }
      // Clear the stale page: keeping old rows/stats while the query
      // failed reads as "current data" — everything must agree that
      // there is none.
      result.value = null
    } finally {
      if (queryId.value === runId) {
        stopElapsed()
        queryId.value = ''
        loading.value = false
      }
    }
  }

  /** Re-run keeping the page position (cached tabs have no implicit
   *  refresh — this is the explicit one). */
  function refresh(): void {
    void load(result.value?.page.offset ?? 0)
  }

  return { result, loading, error, cancelled, elapsedMs, load, cancelLoad, refresh }
}
