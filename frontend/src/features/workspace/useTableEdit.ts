/**
 * Edit buffer for one table tab: cell edits staged in memory (the
 * server knows nothing until apply), the changed-cell bookkeeping the
 * grid renders from, and the apply lifecycle. Display value = buffer
 * ?? original; a cell reverted to its original leaves the buffer (no
 * no-op UPDATEs); a replacing load (dataEpoch) drops the buffer;
 * clearing a cell means NULL.
 */
import { computed, ref } from 'vue'
import { rpc, RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { cancelQuery } from './tableQuery'

export function useTableEdit(context: () => {
  connectionId: string
  schema: string
  table: string
  /** Single-column primary key name; undefined = table not editable. */
  primaryKey?: string
  /** The original cell value as loaded: (row, column) => value. */
  original: (row: number, column: string) => unknown
}) {
  // row -> (column -> staged value); null stages NULL.
  const buffer = ref(new Map<number, Map<string, unknown>>())

  /** The buffer as a wire change set; empty when nothing is staged. */
  const changeSet = computed(() => {
    const info = context()
    if (!info.primaryKey) return null
    const updates: {
      key_values: unknown[]
      sets: { column: string; value: unknown }[]
    }[] = []
    for (const [row, cells] of buffer.value) {
      if (cells.size === 0) continue
      updates.push({
        key_values: [info.original(row, info.primaryKey)],
        sets: [...cells].map(([column, value]) => ({ column, value })),
      })
    }
    return updates.length ? updates : null
  })

  const pending = computed(() => {
    let cells = 0
    for (const rowCells of buffer.value.values()) cells += rowCells.size
    return { rows: buffer.value.size, cells }
  })

  /** Stage one cell. Reverting to the original value unstages it. */
  function stageCell(row: number, column: string, value: unknown): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const original = context().original(row, column)
    const rowCells = buffer.value.get(row) ?? new Map<string, unknown>()
    if (valuesEqual(value, original)) {
      rowCells.delete(column)
    } else {
      rowCells.set(column, value)
    }
    if (rowCells.size === 0) buffer.value.delete(row)
    else buffer.value.set(row, rowCells)
    // Reassign for reactivity: the Map is mutated in place.
    buffer.value = new Map(buffer.value)
  }

  /** Drop one cell's staged edit (staging the original unstages). */
  function unstageCell(row: number, column: string): void {
    stageCell(row, column, context().original(row, column))
  }

  /** Column fill: stage one value across a row range in one batch.
   *  Same cell semantics as stageCell (equal-to-original drops out,
   *  overwriting prior stages), one Map swap for the whole range. */
  function stageColumn(column: string, value: unknown, rows: number): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const next = new Map(buffer.value)
    for (let row = 0; row < rows; row++) {
      const rowCells = next.get(row)
      if (valuesEqual(value, context().original(row, column))) {
        if (!rowCells?.has(column)) continue
        const pruned = new Map(rowCells)
        pruned.delete(column)
        if (pruned.size === 0) next.delete(row)
        else next.set(row, pruned)
      } else {
        const cells = new Map(rowCells ?? [])
        cells.set(column, value)
        next.set(row, cells)
      }
    }
    buffer.value = next
  }

  /** Drop every staged edit. */
  function reset(): void {
    buffer.value = new Map()
  }

  const applying = ref(false)
  const applyError = ref('')
  const applyCancelled = ref(false)
  // The in-flight apply's query_id (query.cancel target); empty while idle.
  const applyId = ref('')
  const cancelRequested = ref(false)

  /** Stop is the primary control; this is only the dead-link backstop —
   *  large transactions can outgrow the 30s rpc default. */
  const APPLY_TIMEOUT_MS = 300_000

  /** Abort the in-flight apply; the server-side transaction rolls back
   *  and the buffer survives for a retry. */
  async function cancelApply(): Promise<void> {
    if (cancelRequested.value || !applyId.value) return
    cancelRequested.value = true
    // Best effort: the apply call itself resolves the UI either way.
    await cancelQuery(applyId.value).catch(() => {})
  }

  /** Commit the buffer: one transaction server-side, cancellable via
   *  query.cancel (Stop rolls back), requery on success, buffer
   *  survives a failure for the user to fix and retry. */
  async function apply(): Promise<boolean> {
    const info = context()
    const updates = changeSet.value
    if (!info.primaryKey || !updates || applying.value) return false
    const runId = uuid()
    applying.value = true
    applyError.value = ''
    applyCancelled.value = false
    cancelRequested.value = false
    applyId.value = runId
    try {
      await rpc(
        'query.apply_changes',
        {
          conn_id: info.connectionId,
          query_id: runId,
          schema: info.schema,
          table: info.table,
          key_columns: [info.primaryKey],
          updates,
        },
        { timeoutMs: APPLY_TIMEOUT_MS },
      )
      reset()
      return true
    } catch (error) {
      // Ensure the server side rolled back even when the give-up was
      // not user-initiated (timeout, dead link); cancelling a finished
      // apply is a no-op.
      await cancelQuery(runId).catch(() => {})
      if (cancelRequested.value) {
        applyCancelled.value = true
      } else {
        applyError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
      }
      return false
    } finally {
      applyId.value = ''
      applying.value = false
    }
  }

  return {
    buffer,
    pending,
    changeSet,
    applying,
    applyError,
    applyCancelled,
    stageCell,
    unstageCell,
    stageColumn,
    reset,
    apply,
    cancelApply,
  }
}

// The driver returns JSON scalars; the grid stages strings and null.
// Loose equality covers number-vs-string round trips (11 vs "11") so a
// reloaded value the server normalized does not read as an edit.
function valuesEqual(staged: unknown, original: unknown): boolean {
  if (staged === null && (original === null || original === undefined)) return true
  if (typeof staged === 'string' && original !== null && original !== undefined) {
    return staged === String(original)
  }
  return staged === original
}
