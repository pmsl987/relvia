/**
 * Edit buffer for one table tab: cell edits and row deletes staged in
 * memory (the server knows nothing until apply), the changed-cell
 * bookkeeping the grid renders from, and the apply lifecycle. Display
 * value = buffer ?? original; a cell reverted to its original leaves
 * the buffer (no no-op UPDATEs); a replacing load (dataEpoch) drops
 * the buffer; clearing a cell means NULL.
 */
import { computed, ref } from 'vue'
import { RpcError } from '@/api/rpc'
import { applyErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { applyChanges, cancelQuery, type RowDelete, type RowUpdate } from '@/api/query'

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
  // Rows staged for delete, keyed by row index like the buffer.
  const deletedRows = ref(new Set<number>())

  /** The buffer as row changes for the wire; null when nothing is staged.
   *  The full change-set envelope (schema/table/keys) is assembled at
   *  apply time from the context. */
  const changeSet = computed<{ updates?: RowUpdate[]; deletes?: RowDelete[] } | null>(() => {
    const info = context()
    if (!info.primaryKey) return null
    const updates: RowUpdate[] = []
    for (const [row, cells] of buffer.value) {
      if (cells.size === 0 || deletedRows.value.has(row)) continue
      updates.push({
        key_values: [info.original(row, info.primaryKey)],
        sets: [...cells].map(([column, value]) => ({ column, value })),
      })
    }
    const key = info.primaryKey // narrowed once; closures below lose it
    const deletes = [...deletedRows.value].map((row) => ({
      key_values: [info.original(row, key)] as unknown[],
    }))
    if (!updates.length && !deletes.length) return null
    return {
      updates: updates.length ? updates : undefined,
      deletes: deletes.length ? deletes : undefined,
    }
  })

  const pending = computed(() => {
    let cells = 0
    for (const rowCells of buffer.value.values()) cells += rowCells.size
    return {
      rows: buffer.value.size + deletedRows.value.size,
      cells,
      deleted: deletedRows.value.size,
    }
  })

  /** The one staging engine: per cell, staging the original unstages
   *  (equality drop), staged-deleted rows are untouchable, and the
   *  whole batch lands in a single buffer swap. Every staging entry —
   *  single cell, selection batch, column fill — routes here, so the
   *  cell semantics live in exactly one place. */
  function stageCells(edits: Array<{ row: number; column: string; value: unknown }>): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const next = new Map(buffer.value)
    for (const change of edits) {
      if (deletedRows.value.has(change.row)) continue // a staged delete owns the row
      const original = context().original(change.row, change.column)
      const rowCells = next.get(change.row)
      if (valuesEqual(change.value, original)) {
        if (!rowCells?.has(change.column)) continue
        const pruned = new Map(rowCells)
        pruned.delete(change.column)
        if (pruned.size === 0) next.delete(change.row)
        else next.set(change.row, pruned)
      } else {
        const staged = new Map(rowCells ?? [])
        staged.set(change.column, change.value)
        next.set(change.row, staged)
      }
    }
    buffer.value = next
  }

  /** Stage one cell. Reverting to the original value unstages it. */
  function stageCell(row: number, column: string, value: unknown): void {
    stageCells([{ row, column, value }])
  }

  /** Drop one cell's staged edit (staging the original unstages). */
  function unstageCell(row: number, column: string): void {
    stageCell(row, column, context().original(row, column))
  }

  /** Selection set-NULL: null across a cell list, one swap. */
  function stageNulls(cells: Array<{ row: number; column: string }>): void {
    stageCells(cells.map((cell) => ({ ...cell, value: null })))
  }

  /** Drop a cell list's staged edits, one swap. Cells holding no
   *  staged edit are no-ops (the engine's equality drop). */
  function unstageCells(cells: Array<{ row: number; column: string }>): void {
    stageCells(
      cells.map((cell) => ({ ...cell, value: context().original(cell.row, cell.column) })),
    )
  }

  /** Batch row deletes (the selection's): each deleted row leaves by
   *  its original key, so its staged cells are meaningless — and
   *  un-deleting does not restore them (the user re-edits). */
  function stageDeletes(rows: number[]): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const nextDeleted = new Set(deletedRows.value)
    const nextBuffer = new Map(buffer.value)
    for (const row of rows) {
      if (nextDeleted.has(row)) continue
      nextDeleted.add(row)
      nextBuffer.delete(row)
    }
    deletedRows.value = nextDeleted
    buffer.value = nextBuffer
  }

  /** Batch un-deletes (the selection's staged rows). */
  function unstageDeletes(rows: number[]): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const next = new Set(deletedRows.value)
    for (const row of rows) next.delete(row)
    deletedRows.value = next
  }

  function stageDelete(row: number): void {
    stageDeletes([row])
  }

  function unstageDelete(row: number): void {
    unstageDeletes([row])
  }

  /** Column fill: one value staged into every loaded row of a column
   *  (the header menu's edit entry). */
  function stageColumn(column: string, value: unknown, rows: number): void {
    const edits: Array<{ row: number; column: string; value: unknown }> = []
    for (let row = 0; row < rows; row++) edits.push({ row, column, value })
    stageCells(edits)
  }

  /** Staged cell count for one column — the hide guard's signal. */
  function columnPending(column: string): number {
    let count = 0
    for (const cells of buffer.value.values()) if (cells.has(column)) count++
    return count
  }

  /** Unstage every cell of one column (hide-with-discard); rows left
   *  empty leave the buffer. Deleted rows are row-level state, not
   *  touched. */
  function unstageColumn(column: string): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const next = new Map<number, Map<string, unknown>>()
    for (const [row, cells] of buffer.value) {
      if (!cells.has(column)) {
        next.set(row, cells)
        continue
      }
      const pruned = new Map(cells)
      pruned.delete(column)
      if (pruned.size > 0) next.set(row, pruned)
    }
    buffer.value = next
  }

  /** Drop every staged edit. */
  function reset(): void {
    buffer.value = new Map()
    deletedRows.value = new Set()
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
    const changes = changeSet.value
    if (!info.primaryKey || !changes || applying.value) return false
    const runId = uuid()
    applying.value = true
    applyError.value = ''
    applyCancelled.value = false
    cancelRequested.value = false
    applyId.value = runId
    try {
      await applyChanges(
        {
          conn_id: info.connectionId,
          query_id: runId,
          schema: info.schema,
          table: info.table,
          key_columns: [info.primaryKey],
          updates: changes.updates,
          deletes: changes.deletes,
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
        applyError.value =
          error instanceof RpcError ? applyErrorMessage(error, changes, info.primaryKey) : String(error)
      }
      return false
    } finally {
      applyId.value = ''
      applying.value = false
    }
  }

  return {
    buffer,
    deletedRows,
    pending,
    changeSet,
    applying,
    applyError,
    applyCancelled,
    stageCells,
    stageCell,
    unstageCell,
    stageNulls,
    unstageCells,
    stageDelete,
    unstageDelete,
    stageDeletes,
    unstageDeletes,
    stageColumn,
    columnPending,
    unstageColumn,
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
