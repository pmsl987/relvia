/**
 * Execution lifecycle for a query tab. One statement runs at a time.
 * The result history only belongs to a run-all (multi-statement) session —
 * a single execution replaces whatever showed before, matching the
 * "one editor, one current result" convention. Cancellation mirrors the
 * table tab's query_id contract.
 */
import { ref, shallowRef } from 'vue'
import { RpcError } from '@/api/rpc'
import { isQueryCancelled, rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
import { cancelQuery, execSql, type QueryResult } from '@/api/query'

export interface HistoryEntry {
  id: string
  sequence: number
  sql: string
  state: 'running' | 'ok' | 'failed' | 'cancelled'
  elapsedMs: number
  result: QueryResult | null
  error: string
}

const HISTORY_LIMIT = 20

export function useSqlExecution(context: () => { connectionId: string; schema: string }) {
  // The presence lease of this editor's statements: the query_id renews
  // while the owning editor lives, and the server reaps the statement
  // when renewals stop.
  const lease = useQueryLease()
  const latest = shallowRef<HistoryEntry | null>(null)
  const running = ref(false)
  const history = ref<HistoryEntry[]>([])

  let queryId = ''
  let cancelRequested = false
  // Stable run number for the history tabs — newest-first reordering and
  // the run/reset cycle must never renumber old entries.
  let nextSequence = 1

  /** Replace one history entry whole: mutating the raw entry would
   *  escape the reactive graph the template tracks. */
  function commitEntry(entryId: string, patch: Partial<HistoryEntry>): void {
    history.value = history.value.map((entry) => (entry.id === entryId ? { ...entry, ...patch } : entry))
    const updated = history.value.find((entry) => entry.id === entryId)
    if (updated && latest.value?.id === entryId) latest.value = updated
  }

  async function runStatement(statement: string): Promise<void> {
    const text = statement.trim()
    if (!text || running.value) return
    const entryId = uuid()
    queryId = entryId
    cancelRequested = false
    running.value = true
    const entry: HistoryEntry = {
      id: entryId,
      sequence: nextSequence++,
      sql: text,
      state: 'running',
      elapsedMs: 0,
      result: null,
      error: '',
    }
    history.value = [entry, ...history.value].slice(0, HISTORY_LIMIT)
    latest.value = entry
    const startedAt = performance.now()
    try {
      const result = await lease.run(entryId, () =>
        execSql({
          conn_id: context().connectionId,
          schema: context().schema,
          sql: text,
          query_id: entryId,
        }),
      )
      if (queryId !== entryId) return
      commitEntry(entryId, { state: 'ok', result })
    } catch (e) {
      if (queryId !== entryId) return
      // A user-initiated abort is a quiet outcome, not a failure. The
      // server-confirmed code covers aborts the local flag never saw.
      if (cancelRequested || isQueryCancelled(e)) {
        commitEntry(entryId, { state: 'cancelled' })
      } else {
        commitEntry(entryId, {
          state: 'failed',
          error: e instanceof RpcError ? rpcErrorMessage(e) : String(e),
        })
      }
    } finally {
      if (queryId === entryId) {
        commitEntry(entryId, { elapsedMs: performance.now() - startedAt })
        running.value = false
      }
    }
  }

  /** A single execution: the new result stands alone — previous runs
   *  don't linger, and the numbering restarts with the new session. */
  async function run(statement: string): Promise<void> {
    history.value = []
    nextSequence = 1
    await runStatement(statement)
  }

  /** Sequential run-all: one statement at a time, each outcome kept as
   *  its own result tab; a failure or abort stops the queue — the rest
   *  would likely depend on it anyway. */
  async function runAll(statements: string[]): Promise<void> {
    history.value = []
    nextSequence = 1
    for (const statement of statements) {
      await runStatement(statement)
      if (latest.value?.state !== 'ok') break
    }
  }

  async function cancel(): Promise<void> {
    if (!queryId || cancelRequested) return
    cancelRequested = true
    await cancelQuery(queryId).catch(() => {})
  }

  /** Drop one result of a run-all session; a removed selected entry
   *  hands the selection to the newest remaining run. */
  function removeEntry(entryId: string, onSelectedRemoved: () => void): void {
    if (history.value.some((entry) => entry.id === entryId && entry.state === 'running')) return
    history.value = history.value.filter((entry) => entry.id !== entryId)
    if (latest.value?.id === entryId) latest.value = history.value[0] ?? null
    onSelectedRemoved()
  }

  return { latest, running, history, run, runAll, cancel, removeEntry }
}
