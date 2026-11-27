/**
 * Edit buffer for one table tab: cell edits, row deletes, and new rows
 * staged in memory (the server knows nothing until apply), the
 * changed-cell bookkeeping the grid renders from, and the apply
 * lifecycle. Display value = buffer ?? original; a cell reverted to
 * its original leaves the buffer (no no-op UPDATEs); a replacing load
 * (dataEpoch) drops the buffer; clearing a cell means NULL. New rows
 * stage the same way — typing into an insert row's cell is the staging
 * event, an all-empty row never enters the change set — so one Apply
 * covers updates, deletes, and inserts alike.
 */
import { computed, ref } from 'vue'
import { RpcError } from '@/api/rpc'
import { applyErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import {
  applyChanges,
  cancelQuery,
  type ApplyResult,
  type RowDelete,
  type RowInsert,
  type RowUpdate,
} from '@/api/query'

/** One staged new row: a stable id (render key and focus target — it
 *  has no row number) plus the cells typed so far; null is an explicit
 *  NULL, absence an untouched cell. */
export interface InsertRow {
  id: string
  values: Map<string, unknown>
}

export function useTableEdit(context: () => {
  connectionId: string
  schema: string
  table: string
  /** Single-column primary key name; undefined = table not editable. */
  /** Every primary-key member, wire order — a composite key pins its
   *  row with the full list. */
  primaryKeys?: string[]
  /** The original cell value as loaded: (row, column) => value. */
  original: (row: number, column: string) => unknown
}) {
  // row -> (column -> staged value); null stages NULL.
  const buffer = ref(new Map<number, Map<string, unknown>>())
  // Rows staged for delete, keyed by row index like the buffer.
  const deletedRows = ref(new Set<number>())
  // Staged new rows, oldest first; ids are the identity (no row
  // numbers — the rows live outside the loaded data).
  const inserts = ref<InsertRow[]>([])

  /** The buffer as row changes for the wire; null when nothing is staged.
   *  The full change-set envelope (schema/table/keys) is assembled at
   *  apply time from the context. */
  const changeSet = computed<
    { updates?: RowUpdate[]; deletes?: RowDelete[]; inserts?: RowInsert[] } | null
  >(() => {
    const info = context()
    if (!info.primaryKeys?.length) return null
    const updates: RowUpdate[] = []
    for (const [row, cells] of buffer.value) {
      if (cells.size === 0 || deletedRows.value.has(row)) continue
      updates.push({
        key_values: info.primaryKeys.map((key) => info.original(row, key)),
        sets: [...cells].map(([column, value]) => ({ column, value })),
      })
    }
    const keys = info.primaryKeys // narrowed once; closures below lose it
    const deletes = [...deletedRows.value].map((row) => ({
      key_values: keys.map((key) => info.original(row, key)) as unknown[],
    }))
    // Only rows with at least one typed cell are real inserts; an
    // all-empty insert row is the form still untouched.
    const wireInserts: RowInsert[] = []
    for (const insert of inserts.value) {
      if (insert.values.size === 0) continue
      wireInserts.push({
        values: [...insert.values].map(([column, value]) => ({ column, value })),
      })
    }
    if (!updates.length && !deletes.length && !wireInserts.length) return null
    return {
      updates: updates.length ? updates : undefined,
      deletes: deletes.length ? deletes : undefined,
      inserts: wireInserts.length ? wireInserts : undefined,
    }
  })

  const pending = computed(() => {
    let cells = 0
    for (const rowCells of buffer.value.values()) cells += rowCells.size
    const inserted = inserts.value.filter((insert) => insert.values.size > 0).length
    return {
      rows: buffer.value.size + deletedRows.value.size + inserted,
      cells,
      deleted: deletedRows.value.size,
      inserted,
    }
  })

  /** The apply guard's scale: every unit is one cell written (modified
   *  or inserted) or one row destroyed — the measure of how much a
   *  mistake at this size costs, and past a threshold of how far it
   *  outruns a glance at the washes. */
  const bulkScale = computed(
    () => pending.value.cells + pending.value.inserted + pending.value.deleted,
  )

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
    invalidateBatch()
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
    invalidateBatch()
    deletedRows.value = nextDeleted
    buffer.value = nextBuffer
  }

  /** Batch un-deletes (the selection's staged rows). */
  function unstageDeletes(rows: number[]): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const next = new Set(deletedRows.value)
    for (const row of rows) next.delete(row)
    invalidateBatch()
    deletedRows.value = next
  }

  function stageDelete(row: number): void {
    stageDeletes([row])
  }

  function unstageDelete(row: number): void {
    unstageDeletes([row])
  }

  /** Staged cell count for one column — the hide guard's signal. */
  function columnPending(column: string): number {
    let count = 0
    for (const cells of buffer.value.values()) if (cells.has(column)) count++
    for (const row of inserts.value) if (row.values.has(column)) count++
    return count
  }

  /** Unstage every cell of one column (hide-with-discard) in both
   *  channels — the buffer and the insert rows; rows left empty leave
   *  the buffer. Deleted rows are row-level state, not touched. */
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
    for (const row of inserts.value) {
      if (row.values.has(column)) setInsertValues(row.id, (values) => values.delete(column))
    }
    invalidateBatch()
    buffer.value = next
  }

  /** Drop every staged edit. */
  function reset(): void {
    buffer.value = new Map()
    deletedRows.value = new Set()
    inserts.value = []
    invalidateBatch()
  }

  /** Drop only the row-index-addressed channels (cell edits + row
   *  deletes): a replacing load made those indices stale. Insert rows
   *  are id-addressed and survive — a reload must not eat the rows
   *  the other channel still holds. Returns the dropped row count for
   *  the notice. */
  function dropEdits(): number {
    const dropped = buffer.value.size + deletedRows.value.size
    if (dropped === 0) return 0
    buffer.value = new Map()
    deletedRows.value = new Set()
    invalidateBatch()
    return dropped
  }

  // --- insert rows: new rows stage like cell edits — typing is the
  // staging event, no submit step. An empty value string unstages the
  // cell (nothing typed = nothing to send), null stages an explicit
  // NULL via the cell menu, like everywhere else. ---

  /** Grow one insert row, optionally seeded with initial cells (the
   *  temporal prefill). Returns the row's id, or '' while an apply is
   *  in flight. */
  function addInsert(seed?: Array<{ column: string; value: unknown }>): string {
    if (applying.value) return ''
    const values = new Map<string, unknown>()
    for (const cell of seed ?? []) values.set(cell.column, cell.value)
    const row: InsertRow = { id: uuid(), values }
    invalidateBatch()
    inserts.value = [...inserts.value, row]
    return row.id
  }

  /** Stage one insert-row cell. `null` is an explicit NULL; an empty
   *  string is a real empty string (string columns take '' as a
   *  value). unstageInsertCell returns a cell to untouched. */
  function stageInsertCell(id: string, column: string, value: string | null): void {
    if (applying.value) return
    setInsertValues(id, (values) => values.set(column, value))
  }

  /** Unstage one insert-row cell (revert to untouched). */
  function unstageInsertCell(id: string, column: string): void {
    setInsertValues(id, (values) => values.delete(column))
  }

  /** Remove one insert row entirely (Esc on an empty row, the row's
   *  remove affordance); a typed row discards its cells with it. */
  function removeInsert(id: string): void {
    if (applying.value) return
    invalidateBatch()
    inserts.value = inserts.value.filter((insert) => insert.id !== id)
  }

  function setInsertValues(id: string, mutate: (values: Map<string, unknown>) => void): void {
    const row = inserts.value.find((insert) => insert.id === id)
    if (!row) return
    const values = new Map(row.values)
    mutate(values)
    row.values = values
    invalidateBatch()
    inserts.value = [...inserts.value]
  }

  const applying = ref(false)
  const applyError = ref('')
  const applyCancelled = ref(false)
  // The in-flight apply's query_id (query.cancel target); empty while idle.
  const applyId = ref('')
  const cancelRequested = ref(false)
  // The staged content's idempotency batch id: one id for the life of
  // the content, so a retry of a failed apply (commit succeeded, the
  // response was lost) replays instead of double-executing. Any buffer
  // mutation invalidates it — the next attempt is different content
  // and must execute. Empty = regenerate at the next apply.
  const batchId = ref('')

  function invalidateBatch(): void {
    batchId.value = ''
  }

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

  /** Commit the buffer: updates, deletes, and insert rows in one
   *  transaction — one mental model (everything unapplied is one
   *  batch), cancellable via query.cancel (Stop rolls back), requery
   *  on success, the buffer survives a failure for the user to fix
   *  and retry. Returns the committed result, or null when nothing
   *  ran or the batch failed. */
  async function apply(): Promise<ApplyResult | null> {
    const info = context()
    const changes = changeSet.value
    if (!info.primaryKeys?.length || !changes || applying.value) return null
    if (!batchId.value) batchId.value = uuid()
    // Wire inserts skip empty rows, the editor shows them — map the
    // wire ordinal back so a failure names the row the user sees.
    const insertOrdinals: number[] = []
    inserts.value.forEach((row, index) => {
      if (row.values.size > 0) insertOrdinals.push(index + 1)
    })
    const sent: {
      updates?: RowUpdate[]
      deletes?: RowDelete[]
      inserts?: RowInsert[]
      insertOrdinals?: number[]
    } = {
      updates: changes.updates,
      deletes: changes.deletes,
      inserts: changes.inserts,
      insertOrdinals,
    }
    applying.value = true
    applyError.value = ''
    applyCancelled.value = false
    cancelRequested.value = false
    applyId.value = batchId.value
    try {
      const result = await applyChanges(
        {
          conn_id: info.connectionId,
          // One id for query.cancel and the idempotency replay: the
          // retry of this exact content replays server-side.
          query_id: batchId.value,
          batch_id: batchId.value,
          schema: info.schema,
          table: info.table,
          key_columns: info.primaryKeys,
          updates: changes.updates,
          deletes: changes.deletes,
          inserts: changes.inserts,
        },
        { timeoutMs: APPLY_TIMEOUT_MS },
      )
      reset()
      return result
    } catch (error) {
      // Ensure the server side rolled back even when the give-up was
      // not user-initiated (timeout, dead link); cancelling a finished
      // apply is a no-op. The batch id survives: the same content
      // retrying must replay, in case the commit landed and only the
      // response went missing.
      await cancelQuery(batchId.value).catch(() => {})
      if (cancelRequested.value) {
        applyCancelled.value = true
      } else {
        applyError.value =
          error instanceof RpcError ? applyErrorMessage(error, sent, info.primaryKeys ?? []) : String(error)
      }
      return null
    } finally {
      applyId.value = ''
      applying.value = false
    }
  }

  return {
    buffer,
    deletedRows,
    inserts,
    pending,
    bulkScale,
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
    columnPending,
    unstageColumn,
    addInsert,
    stageInsertCell,
    unstageInsertCell,
    removeInsert,
    reset,
    dropEdits,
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
