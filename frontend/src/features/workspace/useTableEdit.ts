/**
 * Edit buffer for one table tab: cell edits, row deletes, and new rows
 * staged in memory (the server knows nothing until apply), the
 * changed-cell bookkeeping the grid renders from, and the apply
 * lifecycle. The staged state is a gesture log (draft-grid/ledger) —
 * each staging verb appends one action, and the view is the fold of
 * the log over the loaded page. Display value = buffer ?? original; a
 * cell reverted to its original leaves the view (no no-op UPDATEs); a
 * replacing load (dropEdits) drops the page-indexed actions; clearing
 * a cell means NULL. New rows stage the same way — typing into an
 * insert row's cell is the staging event, an all-empty row never
 * enters the change set — so one Apply covers updates, deletes, and
 * inserts alike.
 */
import { computed, ref } from 'vue'
import { RpcError } from '@/api/rpc'
import { applyErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import type { DraftAction, DraftOp } from '@/components/grid/draft/ledger'
import { undo as popTail } from '@/components/grid/draft/ledger'
import type { CoordinateRowRef, IdentityRowRef } from '@/components/grid/draft/refs'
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

/** The data grid's op addresses: live rows by page coordinate, insert
 *  rows by id. */
export type DataRowRef = CoordinateRowRef | IdentityRowRef<string>
type DataAction = DraftAction<DataRowRef>
type DataOp = DraftOp<DataRowRef>

/** A value no staged cell can carry — the drop count folds against it
 *  so the count reads the log as the outgoing page held it (the
 *  replacing page may already sit under the fold). */
const neverEqual = Symbol()

/** The staged view: the log's fold over the loaded page. The reader is
 *  the page itself — a cell op replaying against the original it
 *  equals leaves no override (the unstage cancels through the log). */
function foldDataPage(
  actions: readonly DataAction[],
  original: (row: number, column: string) => unknown,
): { buffer: Map<number, Map<string, unknown>>; deletedRows: Set<number>; inserts: InsertRow[] } {
  const buffer = new Map<number, Map<string, unknown>>()
  const deletedRows = new Set<number>()
  const inserts: InsertRow[] = []
  const insertById = new Map<string, InsertRow>()
  for (const action of actions) {
    for (const op of action.ops) {
      if (op.kind === 'cell') {
        if (op.row.kind === 'identity') {
          const row = insertById.get(op.row.rowId)
          if (!row) continue
          // undefined returns the cell to untouched; null is an
          // explicit NULL; a string is a real value.
          if (op.after === undefined) row.values.delete(op.field)
          else row.values.set(op.field, op.after)
        } else {
          const row = op.row.index
          if (deletedRows.has(row)) continue // a staged delete owns the row
          let cells = buffer.get(row)
          if (valuesEqual(op.after, original(row, op.field))) {
            if (cells?.delete(op.field) && cells.size === 0) buffer.delete(row)
          } else {
            if (!cells) {
              cells = new Map()
              buffer.set(row, cells)
            }
            cells.set(op.field, op.after)
          }
        }
      } else if (op.kind === 'rowDelete') {
        if (op.row.kind === 'identity') {
          const row = insertById.get(op.row.rowId)
          if (!row) continue
          insertById.delete(op.row.rowId)
          inserts.splice(inserts.indexOf(row), 1)
        } else {
          const row = op.row.index
          if (deletedRows.has(row)) continue
          deletedRows.add(row)
          // the staged cells are meaningless with the row gone
          buffer.delete(row)
        }
      } else if (op.kind === 'rowRestore') {
        if (op.row.kind === 'coordinate') deletedRows.delete(op.row.index)
        // insert rows have no restore — the verb never emits one
      } else if (op.kind === 'rowAdd') {
        const entity = op.entity as InsertRow
        const row: InsertRow = { id: entity.id, values: new Map(entity.values) }
        inserts.push(row)
        insertById.set(row.id, row)
      }
      // rowMove: the data grid never moves rows
    }
  }
  return { buffer, deletedRows, inserts }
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
  /** The loaded page's version, stamped onto the coordinate actions.
   *  A replacing load drops those actions (dropEdits); the fold does
   *  not re-check the stamp. */
  pageEpoch?: number
}) {
  // One gesture appends one action; the staged view is the fold.
  const actions = ref<DataAction[]>([])
  /** Undone gestures, redo head first; any new content clears it. */
  const redoStack = ref<DataAction[]>([])
  /** A gesture in progress collects its ops here; the view folds the
   *  open gesture with the log, so mid-gesture guards read the
   *  would-be state. */
  const gestureOps = ref<DataOp[] | null>(null)
  const effectiveActions = computed<DataAction[]>(() =>
    gestureOps.value !== null ? [...actions.value, { ops: gestureOps.value }] : actions.value,
  )
  const view = computed(() =>
    foldDataPage(effectiveActions.value, (row, column) => context().original(row, column)),
  )
  const buffer = computed(() => view.value.buffer)
  const deletedRows = computed(() => view.value.deletedRows)
  const inserts = computed(() => view.value.inserts)

  /** The coordinate ref one data action addresses a live row by. */
  function dataRef(row: number): CoordinateRowRef {
    return { kind: 'coordinate', index: row, pageEpoch: context().pageEpoch ?? 0 }
  }

  function commit(ops: DataOp[]): void {
    invalidateBatch()
    redoStack.value = []
    actions.value = [...actions.value, { ops }]
  }

  function appendAction(ops: DataOp[]): void {
    if (gestureOps.value !== null) {
      gestureOps.value = [...gestureOps.value, ...ops]
      return
    }
    commit(ops)
  }

  /** One gesture = one action: a multi-verb body (a growing paste, a
   *  menu's per-cell loop) lands as a single undo step. Nested calls
   *  join the outer gesture. */
  function runGesture<T>(body: () => T): T {
    if (gestureOps.value !== null) return body()
    gestureOps.value = []
    try {
      return body()
    } finally {
      const ops = gestureOps.value
      gestureOps.value = null
      if (ops.length > 0) commit(ops)
    }
  }

  /** Pop the tail action onto the redo stack — the last gesture's
   *  staging leaves the log (the transaction window owns the log; undo
   *  stands down). */
  function undo(): void {
    if (applying.value || actions.value.length === 0) return
    invalidateBatch()
    redoStack.value = [actions.value[actions.value.length - 1]!, ...redoStack.value]
    actions.value = popTail(actions.value)
  }

  /** Re-apply the last undone gesture. */
  function redo(): void {
    if (applying.value || redoStack.value.length === 0) return
    invalidateBatch()
    const head = redoStack.value[0]!
    redoStack.value = redoStack.value.slice(1)
    actions.value = [...actions.value, head]
  }

  const canUndo = computed(() => !applying.value && actions.value.length > 0)
  const canRedo = computed(() => !applying.value && redoStack.value.length > 0)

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

  /** The one staging engine: per cell, staged-deleted rows are
   *  untouchable, and the whole batch lands as one action. Reverting a
   *  cell to its original appends the cancel op — the fold drops the
   *  override on replay; with nothing staged the gesture is a no-op.
   *  Every staging entry — single cell, selection batch, column fill —
   *  routes here, so the cell semantics live in exactly one place. */
  function stageCells(edits: Array<{ row: number; column: string; value: unknown }>): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const viewNow = view.value
    const ops: DataOp[] = []
    for (const change of edits) {
      if (viewNow.deletedRows.has(change.row)) continue // a staged delete owns the row
      if (
        valuesEqual(change.value, context().original(change.row, change.column)) &&
        !viewNow.buffer.get(change.row)?.has(change.column)
      ) {
        continue // the original with nothing staged: nothing to cancel
      }
      ops.push({ kind: 'cell', row: dataRef(change.row), field: change.column, after: change.value })
    }
    if (ops.length > 0) appendAction(ops)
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

  /** Batch row deletes (the selection's): one action for the gesture;
   *  each deleted row's staged cells are meaningless — and un-deleting
   *  does not restore them (the user re-edits). */
  function stageDeletes(rows: number[]): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const ops: DataOp[] = []
    for (const row of rows) {
      if (view.value.deletedRows.has(row)) continue
      ops.push({ kind: 'rowDelete', row: dataRef(row) })
    }
    if (ops.length > 0) appendAction(ops)
  }

  /** Batch un-deletes (the selection's staged rows), one action. */
  function unstageDeletes(rows: number[]): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const ops: DataOp[] = []
    for (const row of rows) {
      if (!view.value.deletedRows.has(row)) continue
      ops.push({ kind: 'rowRestore', row: dataRef(row) })
    }
    if (ops.length > 0) appendAction(ops)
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
   *  channels — the page cells cancel through the log, the insert
   *  cells return to untouched; rows left empty leave the view.
   *  Deleted rows are row-level state, not touched. One action. */
  function unstageColumn(column: string): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const original = context().original
    const ops: DataOp[] = []
    for (const [row, cells] of view.value.buffer) {
      if (cells.has(column)) {
        ops.push({ kind: 'cell', row: dataRef(row), field: column, after: original(row, column) })
      }
    }
    for (const row of view.value.inserts) {
      if (row.values.has(column)) {
        ops.push({ kind: 'cell', row: { kind: 'identity', rowId: row.id }, field: column, after: undefined })
      }
    }
    if (ops.length > 0) appendAction(ops)
  }

  /** Drop every staged edit. */
  function reset(): void {
    actions.value = []
    redoStack.value = []
    invalidateBatch()
  }

  /** Drop only the page-coordinate ops (cell edits + row deletes): a
   *  replacing load made those indices stale. A mixed gesture keeps its
   *  insert-side ops; the insert rows' id-addressed actions survive — a
   *  reload must not eat the rows the other channel still holds.
   *  Returns the dropped row count for the notice. */
  function dropEdits(): number {
    const staged = foldDataPage(actions.value, () => neverEqual)
    const dropped = staged.buffer.size + staged.deletedRows.size
    if (dropped === 0) return 0
    actions.value = actions.value.flatMap((action) => {
      const ops = action.ops.filter((op) => op.kind !== 'tableComment' && op.row.kind === 'identity')
      return ops.length > 0 ? [{ ops }] : []
    })
    redoStack.value = []
    invalidateBatch()
    return dropped
  }

  // --- insert rows: new rows stage like cell edits — typing is the
  // staging event, no submit step. An empty value string unstages the
  // cell (nothing typed = nothing to send), null stages an explicit
  // NULL via the cell menu, like everywhere else. ---

  /** Grow one insert row. Returns the row's id, or '' while an apply
   *  is in flight. */
  function addInsert(): string {
    if (applying.value) return ''
    const row: InsertRow = { id: uuid(), values: new Map() }
    appendAction([{ kind: 'rowAdd', row: { kind: 'identity', rowId: row.id }, entity: row }])
    return row.id
  }

  /** Stage one insert-row cell. `null` is an explicit NULL; an empty
   *  string is a real empty string (string columns take '' as a
   *  value). unstageInsertCell returns a cell to untouched. */
  function stageInsertCell(id: string, column: string, value: string | null): void {
    if (applying.value) return
    const row = view.value.inserts.find((candidate) => candidate.id === id)
    if (!row || row.values.get(column) === value) return
    appendAction([{ kind: 'cell', row: { kind: 'identity', rowId: id }, field: column, after: value }])
  }

  /** Unstage one insert-row cell (revert to untouched). */
  function unstageInsertCell(id: string, column: string): void {
    if (applying.value) return // the transaction owns the buffer while in flight
    const row = view.value.inserts.find((candidate) => candidate.id === id)
    if (!row || !row.values.has(column)) return
    appendAction([{ kind: 'cell', row: { kind: 'identity', rowId: id }, field: column, after: undefined }])
  }

  /** Remove one insert row entirely (the strip's remove verb, the
   *  menu's remove row); a typed row discards its cells with it. */
  function removeInsert(id: string): void {
    if (applying.value) return
    if (!view.value.inserts.some((row) => row.id === id)) return
    appendAction([{ kind: 'rowDelete', row: { kind: 'identity', rowId: id } }])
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
   *  batch), cancellable via query.cancel (Stop rolls back). The
   *  buffer survives the round trip either way: on a failure for the
   *  user to fix and retry, on a success until the caller's refetch
   *  has landed (clearing earlier would flash the grid back to the
   *  original values). Returns the committed result, or null when
   *  nothing ran or the batch failed. */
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
    runGesture,
    undo,
    redo,
    canUndo,
    canRedo,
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
