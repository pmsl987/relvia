/**
 * The draft-ledger session: one generic factory, one instance per
 * grid tab (the fields / indexes / foreign keys ledgers each hold
 * one). The log mechanics (stage, gesture bracket, undo/redo) and the
 * grid-instance session state (the epoch the state machine clears on,
 * the tab's own row selection) live here once — the edit session's
 * verbs consume a session instead of repeating the mechanics.
 */

import { computed, shallowRef, ref, type ComputedRef, type Ref } from 'vue'
import {
  fold,
  undo as popTail,
  type DraftAction,
  type DraftOp,
} from '@/components/grid/draft/ledger'
import type { IdentityRowRef } from '@/components/grid/draft/refs'

type LedgerAction = DraftAction<IdentityRowRef<number>>
type LedgerOp = DraftOp<IdentityRowRef<number>>

/** The draft row's shared identity with numeric ids (the structure
 *  ledgers' addressing; fold's own identity admits string ids too). */
export interface StructureRowIdentity {
  id: number
  origin: string | null
  deleted?: boolean
}

export function useDraftLedger<Row extends StructureRowIdentity>() {
  /** The current snapshot the draft stages from; the rebuild verb
   *  replaces it whole. Shallow: the fold clones rows per read, the
   *  snapshot swaps wholesale. */
  const base = shallowRef<Row[]>([])
  const actions = ref<LedgerAction[]>([])
  const redo = ref<LedgerAction[]>([])
  /** A gesture in progress collects its ops beside the log; the fold
   *  reads the would-be state, so mid-gesture guards see it. */
  const gesture = ref<LedgerOp[] | null>(null)
  const effectiveActions = computed<LedgerAction[]>(() =>
    gesture.value !== null ? [...actions.value, { ops: gesture.value }] : actions.value,
  )
  /** The draft view: the fold of the actions over the staged
   *  snapshot. */
  const rows = computed<Row[]>(() => fold(base.value, effectiveActions.value))

  /** Bumped by the verbs that reshuffle or remove rows — the grid's
   *  dataEpoch: stored selection coordinates stop pointing at what
   *  the user clicked, so the grid clears them. A tail add appends
   *  and keeps the prefix, so it does not bump. */
  const epoch = ref(0)

  /** The tab's own row selection (one per grid instance — the two id
   *  spaces of the fields and indexes ledgers never meet). */
  const selectedRowId = ref<number | null>(null)
  const selectedRow = computed<Row | null>(
    () => rows.value.find((row) => row.id === selectedRowId.value) ?? null,
  )

  /** Replace the staged snapshot and empty the log (a reload, a
   *  discard): the draft rebuilds on the given base, the selection
   *  moves to its first row, the epoch clears the grid's
   *  interaction state. */
  function reset(nextBase: Row[]): void {
    base.value = nextBase
    actions.value = []
    redo.value = []
    gesture.value = null
    selectedRowId.value = nextBase[0]?.id ?? null
    epoch.value++
  }

  /** The commit point — any new content clears the redo side. */
  function stage(action: LedgerAction): void {
    redo.value = []
    actions.value = [...actions.value, action]
  }

  /** Ops join the open gesture; with none open, they go onto the log
   *  as one action. */
  function append(ops: LedgerOp[]): void {
    if (gesture.value !== null) {
      gesture.value = [...gesture.value, ...ops]
      return
    }
    stage({ ops })
  }

  /** The tail action swapped whole (a typing run merging into one
   *  action) — a rewrite of committed content clears the redo side
   *  like any other commit. */
  function replaceTail(next: LedgerAction): void {
    redo.value = []
    actions.value = [...actions.value.slice(0, -1), next]
  }

  /** One gesture = one action on the log: a multi-verb body (a
   *  growing paste, a menu's per-cell loop) records as a single undo
   *  step. Nested calls join the outer gesture. */
  function runGesture<T>(body: () => T): T {
    if (gesture.value !== null) return body()
    gesture.value = []
    try {
      return body()
    } finally {
      endGesture()
    }
  }

  /** The handle drag brackets its pointermoves: open at the press,
   *  close at the release — the whole drag is one action. Idempotent. */
  function beginGesture(): void {
    if (gesture.value === null) gesture.value = []
  }

  function endGesture(): void {
    const ops = gesture.value
    gesture.value = null
    if (ops !== null && ops.length > 0) stage({ ops })
  }

  /** Pop the log's tail action onto the redo side — the last gesture
   *  leaves. A drag gesture still open owns the log; undo stands
   *  down. */
  function undo(): void {
    if (gesture.value !== null || actions.value.length === 0) return
    redo.value = [actions.value[actions.value.length - 1]!, ...redo.value]
    actions.value = popTail(actions.value)
  }

  /** Re-apply the last undone gesture. The head pops before it joins
   *  the log — and the replay does not go through `stage`: the redo
   *  side is the replay's own supply, committing a redone action must
   *  keep the remaining gestures. */
  function redoOne(): void {
    if (gesture.value !== null || redo.value.length === 0) return
    const action = redo.value[0]!
    redo.value = redo.value.slice(1)
    actions.value = [...actions.value, action]
  }

  const canUndo: ComputedRef<boolean> = computed(
    () => gesture.value === null && actions.value.length > 0,
  )
  const canRedo: ComputedRef<boolean> = computed(
    () => gesture.value === null && redo.value.length > 0,
  )

  // --- the shared row verbs: the staged delete and the row-move
  // verbs (the selection re-positioning and the epoch bump included —
  // one shape, every ledger) -------------------------------------------

  function rowRef(rowId: number): IdentityRowRef<number> {
    return { kind: 'identity', rowId }
  }

  /** Current rows dim reversibly; brand-new rows leave the view. A
   *  removal reshapes the view — the epoch bumps, and the selection
   *  moves to where a removed row sat. The gesture's rows share one
   *  action (one undo step). */
  function deleteRows(ids: number[]): void {
    const draft = rows.value
    const ops: LedgerOp[] = []
    let reshaped = false
    let removedSelectedSlot: number | null = null
    for (const rowId of ids) {
      const row = draft.find((candidate) => candidate.id === rowId)
      if (!row || row.deleted) continue
      if (row.origin === null) {
        reshaped = true
        if (selectedRowId.value === rowId) {
          removedSelectedSlot = draft.findIndex((candidate) => candidate.id === rowId)
        }
      }
      ops.push({ kind: 'rowDelete', row: rowRef(rowId) })
    }
    if (ops.length === 0) return
    append(ops)
    if (!reshaped) return
    epoch.value++
    if (removedSelectedSlot === null) return
    const remaining = rows.value
    selectedRowId.value = remaining[Math.min(removedSelectedSlot, remaining.length - 1)]?.id ?? null
  }

  function restoreRows(ids: number[]): void {
    const ops: LedgerOp[] = []
    for (const rowId of ids) {
      const row = rows.value.find((candidate) => candidate.id === rowId)
      if (row?.deleted === true) ops.push({ kind: 'rowRestore', row: rowRef(rowId) })
    }
    if (ops.length > 0) append(ops)
  }

  /** Move one row one position up or down (the plan reads the draft's
   *  order as the intended order). */
  function moveRow(rowId: number, direction: -1 | 1): void {
    const draft = rows.value
    const index = draft.findIndex((candidate) => candidate.id === rowId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= draft.length) return
    append([{ kind: 'rowMove', row: rowRef(rowId), to: target }])
    selectedRowId.value = rowId
    epoch.value++
  }

  /** Place one row at an arbitrary index — the drag handle's landing
   *  spot. Clamped; a no-op when the row already sits there. */
  function moveRowTo(rowId: number, targetIndex: number): void {
    const draft = rows.value
    const index = draft.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const target = Math.max(0, Math.min(targetIndex, draft.length - 1))
    if (target === index) return
    append([{ kind: 'rowMove', row: rowRef(rowId), to: target }])
    selectedRowId.value = rowId
    epoch.value++
  }

  /** The tail add — the new row appends; the prefix's coordinates
     survive (no epoch bump). Selects the row unless declined. */
  function appendRow(row: Row, select = true): Row {
    append([{ kind: 'rowAdd', row: rowRef(row.id), entity: row }])
    if (select) selectedRowId.value = row.id
    return row
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position (add then move — the reducer's two ops); the reshape
   *  bumps the epoch. */
  function insertRowAt(row: Row, at: number, select = true): Row {
    append([
      { kind: 'rowAdd', row: rowRef(row.id), entity: row },
      { kind: 'rowMove', row: rowRef(row.id), to: at },
    ])
    if (select) selectedRowId.value = row.id
    epoch.value++
    return row
  }

  return {
    base,
    actions,
    redo,
    gesture,
    effectiveActions,
    rows,
    epoch: epoch as Ref<number>,
    selectedRowId,
    selectedRow,
    reset,
    stage,
    append,
    replaceTail,
    runGesture,
    beginGesture,
    endGesture,
    undo,
    redoOne,
    canUndo,
    canRedo,
    deleteRows,
    restoreRows,
    moveRow,
    moveRowTo,
    appendRow,
    insertRowAt,
  }
}

export type DraftLedger<Row extends StructureRowIdentity = StructureRowIdentity> = ReturnType<
  typeof useDraftLedger<Row>
>
