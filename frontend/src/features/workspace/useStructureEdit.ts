/**
 * The structure tab's editing state: the whole-table draft staged from
 * the live columns, the local diff that drives the editing marks, the
 * debounced plan that renders the real statements server-side, and
 * the apply flow's lifecycle. The host component owns the surface;
 * this owns the buffer, mirroring useTableEdit's lifecycle shape.
 */

import { computed, onScopeDispose, ref, watch } from 'vue'
import { cancelQuery } from '@/api/query'
import {
  fetchColumns,
  fetchTableInfo,
  invalidateColumns,
  type ColumnMeta,
  type ForeignKeyMeta,
  type IndexMeta,
} from '@/api/metadata'
import {
  applyStructure,
  planStructure,
  type StructureApplyResult,
  type StructureDraftInput,
  type StructurePlan,
} from '@/api/structure'
import { RpcError } from '@/api/rpc'
import { fold, undo as popTail, type DraftAction, type DraftOp } from '@/components/grid/draft/ledger'
import type { IdentityRowRef } from '@/components/grid/draft/refs'
import { uuid } from '@/lib/id'
import { parseReferenceText } from '@/lib/parseReference'
import { diffForeignKeys, type StructureDraftForeignKey } from '@/lib/foreignKeyDiff'
import { parseIndexParts } from '@/lib/parseIndexParts'
import {
  diffIndexes,
  type StructureDraftIndex,
} from '@/lib/indexDiff'
import {
  diffStructure,
  type StructureDraftColumn,
  type StructureField,
} from '@/lib/structureDiff'
import {
  familyWordOf,
  splitTypeText,
  withTypeHeadStashed,
  withTypeParams,
} from '@/lib/mysqlTypes'

/** Milliseconds a quiet draft waits before asking for a plan. */
export const PLAN_DEBOUNCE_MS = 150

export function useStructureEdit(tab: {
  connectionId: string
  schema: string
  table: string
}) {
  // --- the live snapshot and the draft staged from it ----------------

  const original = ref<ColumnMeta[]>([])
  const originalTableComment = ref('')
  /** The live primary key's member columns in key order, resolved
   *  from the table's indexes; empty when the table has none. */
  const livePrimaryKey = ref<string[]>([])
  /** The live secondary indexes (PRIMARY excluded — the columns face's
   *  key marks carry it); the index face's diff baseline. */
  const originalIndexes = ref<IndexMeta[]>([])
  /** The live foreign key constraints; the foreign keys section's
   *  read baseline (editing lands with its own batch). */
  const originalForeignKeys = ref<ForeignKeyMeta[]>([])
  /** The faces' ledgers: one gesture appends one action, and the draft
   *  views are the folds over the staged snapshots. A gesture in
   *  progress collects its ops beside the log; the fold reads the
   *  would-be state, so mid-gesture guards see it. */
  const draftBase = ref<StructureDraftColumn[]>([])
  const draftActions = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const draftRedo = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const draftGesture = ref<DraftOp<IdentityRowRef<number>>[] | null>(null)
  const effectiveDraftActions = computed<DraftAction<IdentityRowRef<number>>[]>(() =>
    draftGesture.value !== null
      ? [...draftActions.value, { ops: draftGesture.value }]
      : draftActions.value,
  )
  const draft = computed<StructureDraftColumn[]>(() =>
    fold(draftBase.value, effectiveDraftActions.value),
  )
  const indexDraftBase = ref<StructureDraftIndex[]>([])
  const indexActions = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const indexRedo = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const indexGesture = ref<DraftOp<IdentityRowRef<number>>[] | null>(null)
  const effectiveIndexActions = computed<DraftAction<IdentityRowRef<number>>[]>(() =>
    indexGesture.value !== null
      ? [...indexActions.value, { ops: indexGesture.value }]
      : indexActions.value,
  )
  const indexDraft = computed<StructureDraftIndex[]>(() =>
    fold(indexDraftBase.value, effectiveIndexActions.value),
  )
  const fkDraftBase = ref<StructureDraftForeignKey[]>([])
  const fkActions = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const fkRedo = ref<DraftAction<IdentityRowRef<number>>[]>([])
  const fkGesture = ref<DraftOp<IdentityRowRef<number>>[] | null>(null)
  const effectiveFkActions = computed<DraftAction<IdentityRowRef<number>>[]>(() =>
    fkGesture.value !== null ? [...fkActions.value, { ops: fkGesture.value }] : fkActions.value,
  )
  const fkDraft = computed<StructureDraftForeignKey[]>(() =>
    fold(fkDraftBase.value, effectiveFkActions.value),
  )
  const nextRowId = ref(1)
  const nextIndexRowId = ref(1)
  const nextFkRowId = ref(1)
  /** New index rows whose name still rides the derived suggestion —
   *  the first user edit of the name retires it; a parts edit
   *  re-derives while the row stays untouched. */
  const derivedIndexNames = new Set<number>()

  const loading = ref(true)
  const error = ref('')

  function draftFromColumns(columns: ColumnMeta[]): StructureDraftColumn[] {
    return columns.map((column, index) => ({
      id: index + 1,
      origin: column.name,
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      default: column.default ?? null,
      comment: column.comment,
      primary: livePrimaryKey.value.includes(column.name),
      // The rare attributes stage as undefined = untouched: the form's
      // first paint reads the live column (through the host's stand-in
      // readers), and the draft only learns a field when the user
      // touches it.
      autoIncrement: column.extra?.includes('auto_increment') ? ('on' as const) : ('off' as const),
      onUpdate: column.extra?.includes('on update ')
        ? column.extra.slice(column.extra.indexOf('on update ') + 'on update '.length).trim()
        : '',
      charset: column.charset ?? '',
      collation: column.collation ?? '',
      invisible: column.extra?.includes('INVISIBLE') ? ('on' as const) : ('off' as const),
    }))
  }

  function rebuildDraft(): void {
    draftBase.value = draftFromColumns(original.value)
    draftActions.value = []
    draftRedo.value = []
    nextRowId.value = original.value.length + 1
    selectedRowId.value = draftBase.value[0]?.id ?? null
    paramStashByRow.clear()
    structureEpoch.value++
  }

  /** The index face's draft staged from the live secondary indexes
   *  (PRIMARY excluded). The parts cell stages as free text — the
   *  parts' rendered spelling (column, prefix, desc, expression). */
  function draftFromIndexes(indexes: IndexMeta[]): StructureDraftIndex[] {
    return indexes
      .filter((index) => index.name !== 'PRIMARY')
      .map((index) => ({
        id: nextIdForIndex(index.name),
        origin: index.name,
        name: index.name,
        kind: '', // untouched — the live kind carries
        unique: null,
        partsText: renderIndexParts(index),
        invisible: '',
        comment: null,
      }))
  }

  /** Render one live index's parts into the parts cell's text form.
   *  Bare column names — the grid's value convention (Field, Type,
   *  and Default all render bare); the quoted spelling is the SQL
   *  preview's business. */
  function renderIndexParts(index: IndexMeta): string {
    const parts: Array<{ column?: string; prefix?: number; desc?: boolean; expression?: string }> =
      index.parts ?? index.columns.map((column) => ({ column, prefix: 0, desc: false }))
    return parts
      .map((part) => {
        const desc = part.desc ? ' DESC' : ''
        if (part.expression) return `(${part.expression})${desc}`
        const prefix = part.prefix ? `(${part.prefix})` : ''
        return `${part.column ?? ''}${prefix}${desc}`
      })
      .join(', ')
  }

  /** Stable ids across reloads: name-keyed when possible, falls back
   *  to the running counter. */
  const indexRowIdByName = new Map<string, number>()
  function nextIdForIndex(name: string): number {
    const known = indexRowIdByName.get(name)
    if (known !== undefined) return known
    const id = nextIndexRowId.value++
    indexRowIdByName.set(name, id)
    return id
  }

  function rebuildIndexDraft(): void {
    indexDraftBase.value = draftFromIndexes(originalIndexes.value)
    indexActions.value = []
    indexRedo.value = []
    indexRowIdByName.clear()
    for (const row of indexDraftBase.value) indexRowIdByName.set(row.name, row.id)
    derivedIndexNames.clear()
  }

  /** The foreign keys section's draft staged from the live constraint
   *  aggregates. The reference cell stages as free text — the
   *  reference's rendered spelling `table(col, col)`; the actions
   *  stage as the staged words ('' carries the live value). */
  function draftFromForeignKeys(constraints: ForeignKeyMeta[]): StructureDraftForeignKey[] {
    return constraints.map((constraint) => ({
      id: nextIdForForeignKey(constraint.name),
      origin: constraint.name,
      name: constraint.name,
      columns: [...constraint.columns],
      referenceText: `${constraint.ref_table}(${constraint.ref_columns.join(', ')})`,
      onUpdate: '',
      onDelete: '',
    }))
  }

  const fkRowIdByName = new Map<string, number>()
  function nextIdForForeignKey(name: string): number {
    const known = fkRowIdByName.get(name)
    if (known !== undefined) return known
    const id = nextFkRowId.value++
    fkRowIdByName.set(name, id)
    return id
  }

  function rebuildFkDraft(): void {
    fkDraftBase.value = draftFromForeignKeys(originalForeignKeys.value)
    fkActions.value = []
    fkRedo.value = []
    fkRowIdByName.clear()
    for (const row of fkDraftBase.value) fkRowIdByName.set(row.name, row.id)
  }

  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      // The comment rides the table info (fetchColumns carries no
      // table-level attributes).
      const [columns, info] = await Promise.all([
        fetchColumns(tab.connectionId, tab.schema, tab.table),
        fetchTableInfo(tab.connectionId, tab.schema, tab.table),
      ])
      original.value = columns
      originalTableComment.value =
        info.properties.find((property) => property.name === 'Comment')?.value ?? ''
      const pkIndex = info.indexes.find((index) => index.name === 'PRIMARY')
      livePrimaryKey.value = pkIndex ? pkIndex.columns : []
      originalIndexes.value = info.indexes
      originalForeignKeys.value = info.foreign_key_constraints ?? []
      rebuildDraft()
      rebuildIndexDraft()
      rebuildFkDraft()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      loading.value = false
    }
  }

  /** Refetch after an apply changed the live shape; the draft rebuilds
   *  on what actually landed. */
  async function reload(): Promise<void> {
    invalidateColumns(tab.connectionId, tab.schema, tab.table)
    await load()
  }

  // --- staging verbs ---------------------------------------------------

  const selectedRowId = ref<number | null>(null)
  const selectedRow = computed(() =>
    draft.value.find((row) => row.id === selectedRowId.value) ?? null,
  )

  /** Bumped by the verbs that reshuffle or remove rows — the grid's
   *  dataEpoch: stored selection coordinates stop pointing at what the
   *  user clicked, so the grid clears them. A tail add appends and
   *  keeps the prefix, so it does not bump. */
  const structureEpoch = ref(0)

  /** Each row's stashed type parameters, by family word — a null
   *  entry says the family stood bare; no entry says the row never
   *  carried the family (the mainstream fill's condition). Plain
   *  state, not reactive: only staging reads it. */
  const paramStashByRow = new Map<number, Map<string, string | null>>()

  function stashOfRow(rowId: number): Map<string, string | null> {
    let stash = paramStashByRow.get(rowId)
    if (!stash) {
      stash = new Map()
      paramStashByRow.set(rowId, stash)
    }
    return stash
  }

  const columnRef = (rowId: number): IdentityRowRef<number> => ({ kind: 'identity', rowId })

  /** The faces' commit points — any new content clears the redo side. */
  function commitDraft(action: DraftAction<IdentityRowRef<number>>): void {
    draftRedo.value = []
    draftActions.value = [...draftActions.value, action]
  }

  function commitIndex(action: DraftAction<IdentityRowRef<number>>): void {
    indexRedo.value = []
    indexActions.value = [...indexActions.value, action]
  }

  function appendDraftAction(ops: DraftOp<IdentityRowRef<number>>[]): void {
    if (draftGesture.value !== null) {
      draftGesture.value = [...draftGesture.value, ...ops]
      return
    }
    commitDraft({ ops })
  }

  function appendIndexAction(ops: DraftOp<IdentityRowRef<number>>[]): void {
    if (indexGesture.value !== null) {
      indexGesture.value = [...indexGesture.value, ...ops]
      return
    }
    commitIndex({ ops })
  }

  function commitFk(action: DraftAction<IdentityRowRef<number>>): void {
    fkRedo.value = []
    fkActions.value = [...fkActions.value, action]
  }

  function appendFkAction(ops: DraftOp<IdentityRowRef<number>>[]): void {
    if (fkGesture.value !== null) {
      fkGesture.value = [...fkGesture.value, ...ops]
      return
    }
    commitFk({ ops })
  }

  /** One gesture = one action on one face's log: a multi-verb body (a
   *  growing paste, a menu's per-cell loop) lands as a single undo
   *  step. Nested calls join the outer gesture. */
  function runGesture<Face extends 'draft' | 'index' | 'fk', T>(
    face: Face,
    body: () => T,
  ): T {
    const open = face === 'draft' ? draftGesture : face === 'index' ? indexGesture : fkGesture
    if (open.value !== null) return body()
    open.value = []
    try {
      return body()
    } finally {
      const ops = open.value
      open.value = null
      if (ops.length > 0) {
        const action = { ops }
        if (face === 'draft') commitDraft(action)
        else if (face === 'index') commitIndex(action)
        else commitFk(action)
      }
    }
  }

  /** The grip drag brackets its pointermoves: open at the press, close
   *  at the release — the whole drag is one action. Idempotent. */
  function beginGesture(face: 'draft' | 'index' | 'fk'): void {
    const open = face === 'draft' ? draftGesture : face === 'index' ? indexGesture : fkGesture
    if (open.value === null) open.value = []
  }

  function endGesture(face: 'draft' | 'index' | 'fk'): void {
    const open = face === 'draft' ? draftGesture : face === 'index' ? indexGesture : fkGesture
    const ops = open.value
    open.value = null
    if (ops !== null && ops.length > 0) {
      const action = { ops }
      if (face === 'draft') commitDraft(action)
      else if (face === 'index') commitIndex(action)
      else commitFk(action)
    }
  }

  /** Pop the face log's tail action onto the face's redo side — the
   *  last gesture leaves. A drag gesture still open owns the log;
   *  undo stands down. */
  function undoFields(): void {
    if (draftGesture.value !== null || draftActions.value.length === 0) return
    draftRedo.value = [draftActions.value[draftActions.value.length - 1]!, ...draftRedo.value]
    draftActions.value = popTail(draftActions.value)
  }

  function undoIndexes(): void {
    if (indexGesture.value !== null || indexActions.value.length === 0) return
    indexRedo.value = [indexActions.value[indexActions.value.length - 1]!, ...indexRedo.value]
    indexActions.value = popTail(indexActions.value)
  }

  function undoForeignKeys(): void {
    if (fkGesture.value !== null || fkActions.value.length === 0) return
    fkRedo.value = [fkActions.value[fkActions.value.length - 1]!, ...fkRedo.value]
    fkActions.value = popTail(fkActions.value)
  }

  /** Re-apply the face's last undone gesture. */
  function redoFields(): void {
    if (draftGesture.value !== null || draftRedo.value.length === 0) return
    commitDraft(draftRedo.value[0]!)
    draftRedo.value = draftRedo.value.slice(1)
  }

  function redoIndexes(): void {
    if (indexGesture.value !== null || indexRedo.value.length === 0) return
    commitIndex(indexRedo.value[0]!)
    indexRedo.value = indexRedo.value.slice(1)
  }

  function redoForeignKeys(): void {
    if (fkGesture.value !== null || fkRedo.value.length === 0) return
    commitFk(fkRedo.value[0]!)
    fkRedo.value = fkRedo.value.slice(1)
  }

  const canUndoFields = computed(
    () => !applying.value && draftGesture.value === null && draftActions.value.length > 0,
  )
  const canUndoIndexes = computed(
    () => !applying.value && indexGesture.value === null && indexActions.value.length > 0,
  )
  const canUndoForeignKeys = computed(
    () => !applying.value && fkGesture.value === null && fkActions.value.length > 0,
  )
  const canRedoFields = computed(
    () => !applying.value && draftGesture.value === null && draftRedo.value.length > 0,
  )
  const canRedoIndexes = computed(
    () => !applying.value && indexGesture.value === null && indexRedo.value.length > 0,
  )
  const canRedoForeignKeys = computed(
    () => !applying.value && fkGesture.value === null && fkRedo.value.length > 0,
  )

  /** One gesture's cell writes as one action; fields already carrying
   *  their value drop out (a no-op gesture costs no undo step). */
  function stageWrites(rowId: number, writes: Array<{ field: string; after: unknown }>): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row) return
    const record = row as unknown as Record<string, unknown>
    const ops = writes
      .filter((write) => record[write.field] !== write.after)
      .map((write) => ({
        kind: 'cell' as const,
        row: columnRef(rowId),
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) appendDraftAction(ops)
  }

  /** The comment's ledger entry: consecutive writes merge into the
   *  tail action — one typing run is one gesture. */
  function stageTableComment(text: string): void {
    const log = draftActions.value
    const tail = log[log.length - 1]
    if (tail && tail.ops.length === 1 && tail.ops[0].kind === 'tableComment') {
      draftActions.value = [...log.slice(0, -1), { ops: [{ kind: 'tableComment', after: text }] }]
      return
    }
    appendDraftAction([{ kind: 'tableComment', after: text }])
  }

  const tableComment = computed({
    get: () => {
      let comment = originalTableComment.value
      for (const action of draftActions.value) {
        for (const op of action.ops) if (op.kind === 'tableComment') comment = op.after
      }
      return comment
    },
    set: (text: string) => stageTableComment(text),
  })

  function stageField(rowId: number, field: StructureField, value: string | boolean | null): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'nullable') {
      // Booleans arrive from the column's checkbox (the nullable
      // value itself); text arrives only as structured paste, and the
      // two vocabularies fold differently — the server's YES/NO speaks
      // nullability, the cell's own true/false speaks its NOT NULL
      // paint. Unrecognized spellings leave the row alone.
      let nullable: boolean | null = null
      if (typeof value === 'boolean') {
        nullable = value
      } else {
        const lowered = typeof value === 'string' ? value.trim().toLowerCase() : ''
        if (['yes', 'y'].includes(lowered)) nullable = true
        else if (['no', 'n'].includes(lowered)) nullable = false
        else if (['true', '1'].includes(lowered)) nullable = false
        else if (['false', '0'].includes(lowered)) nullable = true
      }
      if (nullable === null) return
      stageWrites(rowId, [{ field: 'nullable', after: nullable }])
      return
    }
    if (field === 'primary') {
      if (typeof value !== 'boolean') return
      stageWrites(rowId, [{ field: 'primary', after: value }])
      return
    }
    // The default field carries null and the empty string as distinct
    // states — the cell's vocabulary layer (mysqlDefaults) folds text
    // before staging; the value lands here as given.
    if (field === 'default') {
      stageWrites(rowId, [{ field: 'default', after: typeof value === 'string' ? value : null }])
      return
    }
    if (field === 'type') {
      // A Type-cell commit: the incoming text (a bare family head, or
      // a whole type) composes against the row's stash — the outgoing
      // family's parameters park, the incoming family's restore or
      // fill. Both sides of the swap sync to the stash.
      const stash = stashOfRow(rowId)
      const before = splitTypeText(row.type)
      const next = withTypeHeadStashed(String(value ?? ''), (family) => stash.get(family))
      const after = splitTypeText(next)
      stash.set(familyWordOf(before.head), before.params)
      stash.set(familyWordOf(after.head), after.params)
      stageWrites(rowId, [{ field: 'type', after: next }])
      return
    }
    const text = typeof value === 'string' ? value : value == null ? '' : String(value)
    if (field === 'name') stageWrites(rowId, [{ field: 'name', after: text.trim() }])
    else if (field === 'comment') stageWrites(rowId, [{ field: 'comment', after: text }])
    else if (field === 'auto_increment') {
      if (value === 'on' || value === 'off') stageWrites(rowId, [{ field: 'autoIncrement', after: value }])
    } else if (field === 'invisible') {
      if (value === 'on' || value === 'off') stageWrites(rowId, [{ field: 'invisible', after: value }])
    } else if (field === 'on_update') {
      stageWrites(rowId, [{ field: 'onUpdate', after: text }])
    } else if (field === 'charset') {
      // The form stages the pair through the one field: a staged
      // charset text carries "charset" or "charset:collation" — the
      // empty string hands the pair back to the table default.
      const [charsetPart, collationPart] = text.split(':')
      stageWrites(rowId, [
        { field: 'charset', after: charsetPart ?? '' },
        { field: 'collation', after: collationPart ?? '' },
      ])
    }
  }

  /** A Value-cell commit: the parameters compose onto the current
   *  head directly — an explicit clear is intent, so the stash learns
   *  it (a later head re-pick restores the cleared state, not the
   *  mainstream fill). */
  function stageTypeParams(rowId: number, text: string): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    const next = withTypeParams(row.type, text)
    const after = splitTypeText(next)
    stashOfRow(rowId).set(familyWordOf(after.head), after.params)
    stageWrites(rowId, [{ field: 'type', after: next }])
  }

  function newColumnRow(): StructureDraftColumn {
    return {
      id: nextRowId.value++,
      origin: null,
      name: '',
      type: '',
      nullable: true,
      default: null,
      comment: '',
      primary: false,
      autoIncrement: 'off',
      onUpdate: '',
      charset: '',
      collation: '',
      invisible: 'off',
    }
  }

  /** The tail add — the new row appends; the prefix's coordinates
   *  survive (no epoch bump) and the selection rides to the row. */
  function addColumn(): StructureDraftColumn {
    const row = newColumnRow()
    appendDraftAction([{ kind: 'rowAdd', row: columnRef(row.id), entity: row }])
    selectedRowId.value = row.id
    return row
  }

  /** The insert-before add: the row lands at the anchor's seat (add
   *  then move — the reducer's two ops); the reshape bumps the epoch. */
  function insertColumnBefore(rowId: number): void {
    const seat = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (seat < 0) return
    const row = newColumnRow()
    appendDraftAction([
      { kind: 'rowAdd', row: columnRef(row.id), entity: row },
      { kind: 'rowMove', row: columnRef(row.id), to: seat },
    ])
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** A live row dims reversibly; a brand-new row leaves the view. A
   *  removal reshapes the view — the epoch bumps, and the selection
   *  re-seats at a removed row's place. The gesture's rows share one
   *  action (one undo step). */
  function stageDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    let reshaped = false
    let removedSelectedSeat: number | null = null
    for (const rowId of rowIds) {
      const row = draft.value.find((candidate) => candidate.id === rowId)
      if (!row || row.deleted) continue
      if (row.origin === null) {
        reshaped = true
        if (selectedRowId.value === rowId) {
          removedSelectedSeat = draft.value.findIndex((candidate) => candidate.id === rowId)
        }
      }
      ops.push({ kind: 'rowDelete', row: columnRef(rowId) })
    }
    if (ops.length === 0) return
    appendDraftAction(ops)
    if (!reshaped) return
    structureEpoch.value++
    if (removedSelectedSeat === null) return
    const remaining = draft.value
    selectedRowId.value = remaining[Math.min(removedSelectedSeat, remaining.length - 1)]?.id ?? null
  }

  function stageDelete(rowId: number): void {
    stageDeletes([rowId])
  }

  function unstageDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    for (const rowId of rowIds) {
      const row = draft.value.find((candidate) => candidate.id === rowId)
      if (row?.deleted === true) ops.push({ kind: 'rowRestore', row: columnRef(rowId) })
    }
    if (ops.length > 0) appendDraftAction(ops)
  }

  function unstageDelete(rowId: number): void {
    unstageDeletes([rowId])
  }

  /** Move one row one seat up or down. The plan reads the draft's
   *  order as the intended column order (AFTER/FIRST clauses). */
  function moveRow(rowId: number, direction: -1 | 1): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= draft.value.length) return
    appendDraftAction([{ kind: 'rowMove', row: columnRef(rowId), to: target }])
    selectedRowId.value = rowId
    structureEpoch.value++
  }

  /** Seat one row at an arbitrary index — the drag grip's landing.
   *  Clamped; a no-op when the row already sits there. */
  function moveRowTo(rowId: number, targetIndex: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const target = Math.max(0, Math.min(targetIndex, draft.value.length - 1))
    if (target === index) return
    appendDraftAction([{ kind: 'rowMove', row: columnRef(rowId), to: target }])
    selectedRowId.value = rowId
    structureEpoch.value++
  }

  /** One field's unstage for the columns face — the draft field
   *  returns to the live column's value. False when there is nothing
   *  to return to: a deleted or brand-new row, or an unknown field. */
  function unstageField(rowId: number, field: string): boolean {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted || row.origin === null) return false
    const live = original.value.find((column) => column.name === row.origin)
    if (!live) return false
    if (field === 'name') stageWrites(rowId, [{ field, after: live.name }])
    else if (field === 'type') stageWrites(rowId, [{ field, after: live.type }])
    else if (field === 'nullable') stageWrites(rowId, [{ field, after: live.nullable }])
    else if (field === 'default') stageWrites(rowId, [{ field, after: live.default ?? null }])
    else if (field === 'comment') stageWrites(rowId, [{ field, after: live.comment }])
    else return false
    return true
  }

  function resetAll(): void {
    rebuildDraft()
    rebuildIndexDraft()
    rebuildFkDraft()
  }

  // --- the foreign keys section's staging verbs -------------------------

  const fkRef = (rowId: number): IdentityRowRef<number> => ({ kind: 'identity', rowId })

  /** One gesture's cell writes as one action; fields already carrying
   *  their value drop out (a no-op gesture costs no undo step) — the
   *  columns list compares by value, the rest by identity. */
  function stageFkWrites(rowId: number, writes: Array<{ field: string; after: unknown }>): void {
    const row = fkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row) return
    const record = row as unknown as Record<string, unknown>
    const ops = writes
      .filter((write) => {
        const current = record[write.field]
        if (Array.isArray(write.after) && Array.isArray(current)) {
          return JSON.stringify(current) !== JSON.stringify(write.after)
        }
        return current !== write.after
      })
      .map((write) => ({
        kind: 'cell' as const,
        row: fkRef(rowId),
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) appendFkAction(ops)
  }

  /** Stage one foreign key field. The field words are the draft row's
   *  own property names (the fold writes them verbatim); reference
   *  stages through referenceText, the actions stage the staged word
   *  unless it reads as the live value's synonym — then '' (the
   *  buffer records edits, not spellings). */
  function stageForeignKeyField(rowId: number, field: string, value: string | string[]): void {
    const row = fkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      stageFkWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'columns') {
      stageFkWrites(rowId, [{ field, after: value }])
    } else if (field === 'reference') {
      stageFkWrites(rowId, [{ field: 'referenceText', after: String(value).trim() }])
    } else if (field === 'on_update' || field === 'on_delete') {
      const word = String(value).trim().toLowerCase()
      const property = field === 'on_update' ? 'onUpdate' : 'onDelete'
      if (!actionWords.has(word)) {
        stageFkWrites(rowId, [{ field: property, after: '' }])
        return
      }
      const live = originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
      const liveWord = field === 'on_update' ? live?.on_update : live?.on_delete
      stageFkWrites(rowId, [
        { field: property, after: sameActionWord(liveWord, word) ? '' : word },
      ])
    }
  }

  /** The synonym-folded action comparison: case-insensitive, NO ACTION
   *  and RESTRICT one behavior. A missing live side (a new row)
   *  matches nothing. */
  function sameActionWord(live: string | undefined, staged: string): boolean {
    if (live === undefined) return false
    const liveWord = live.trim().toLowerCase()
    if (liveWord === staged) return true
    return (liveWord === 'no action' && staged === 'restrict') ||
      (liveWord === 'restrict' && staged === 'no action')
  }

  /** The staged action words the wire accepts (folded on stage). */
  const actionWords = new Set(['restrict', 'cascade', 'set null', 'no action'])

  function newForeignKeyRow(): StructureDraftForeignKey {
    return {
      id: nextFkRowId.value++,
      origin: null,
      name: '',
      columns: [],
      referenceText: '',
      onUpdate: '',
      onDelete: '',
    }
  }

  /** The tail add — the new row appends; the prefix's coordinates
   *  survive (no epoch bump) and the selection rides to the row. */
  function addForeignKey(): StructureDraftForeignKey {
    const row = newForeignKeyRow()
    appendFkAction([{ kind: 'rowAdd', row: fkRef(row.id), entity: row }])
    return row
  }

  /** The insert-before add: the row lands at the anchor's seat (add
   *  then move — the reducer's two ops); the reshape bumps the epoch
   *  (stored coordinates stop matching). */
  function insertForeignKeyBefore(rowId: number): void {
    const seat = fkDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (seat < 0) return
    const row = newForeignKeyRow()
    appendFkAction([
      { kind: 'rowAdd', row: fkRef(row.id), entity: row },
      { kind: 'rowMove', row: fkRef(row.id), to: seat },
    ])
    structureEpoch.value++
  }

  /** A live row dims reversibly; a brand-new row leaves the view. */
  function stageForeignKeyDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    let reshaped = false
    let removedSelectedSeat: number | null = null
    for (const rowId of rowIds) {
      const row = fkDraft.value.find((candidate) => candidate.id === rowId)
      if (!row || row.deleted) continue
      if (row.origin === null) {
        reshaped = true
        if (selectedRowId.value === rowId) {
          removedSelectedSeat = fkDraft.value.findIndex((candidate) => candidate.id === rowId)
        }
      }
      ops.push({ kind: 'rowDelete', row: fkRef(rowId) })
    }
    if (ops.length === 0) return
    appendFkAction(ops)
    if (!reshaped) return
    structureEpoch.value++
    if (removedSelectedSeat === null) return
    const remaining = fkDraft.value
    selectedRowId.value = remaining[Math.min(removedSelectedSeat, remaining.length - 1)]?.id ?? null
  }

  function stageForeignKeyDelete(rowId: number): void {
    stageForeignKeyDeletes([rowId])
  }

  function unstageForeignKeyDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    for (const rowId of rowIds) {
      const row = fkDraft.value.find((candidate) => candidate.id === rowId)
      if (row?.deleted === true) ops.push({ kind: 'rowRestore', row: fkRef(rowId) })
    }
    if (ops.length > 0) appendFkAction(ops)
  }

  function unstageForeignKeyDelete(rowId: number): void {
    unstageForeignKeyDeletes([rowId])
  }

  /** One field's unstage — the staged value returns to the live
   *  constraint's. False when there is nothing to return to. */
  function unstageForeignKeyField(rowId: number, field: string): boolean {
    const row = fkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted || row.origin === null) return false
    const live = originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
    if (!live) return false
    if (field === 'name') stageFkWrites(rowId, [{ field, after: live.name }])
    else if (field === 'columns') stageFkWrites(rowId, [{ field, after: [...live.columns] }])
    else if (field === 'reference') stageFkWrites(rowId, [{ field: 'referenceText', after: `${live.ref_table}(${live.ref_columns.join(', ')})` }])
    else if (field === 'on_update') stageFkWrites(rowId, [{ field: 'onUpdate', after: '' }])
    else if (field === 'on_delete') stageFkWrites(rowId, [{ field: 'onDelete', after: '' }])
    else return false
    return true
  }

  // --- index-face staging verbs -----------------------------------------

  /** The name suggestion: the key list's column names joined under the
   *  idx_ prefix; a parts text with no plain column parts derives
   *  nothing (the database adjudicates those). */
  function deriveIndexName(partsText: string): string {
    const columns = (parseIndexParts(partsText) ?? [])
      .map((part) => part.column ?? '')
      .filter(Boolean)
    return columns.length > 0 ? `idx_${columns.join('_')}` : ''
  }

  const indexRef = (rowId: number): IdentityRowRef<number> => ({ kind: 'identity', rowId })

  /** One gesture's cell writes as one action; fields already carrying
   *  their value drop out (a no-op gesture costs no undo step). */
  function stageIndexWrites(rowId: number, writes: Array<{ field: string; after: unknown }>): void {
    const row = indexDraft.value.find((candidate) => candidate.id === rowId)
    if (!row) return
    const record = row as unknown as Record<string, unknown>
    const ops = writes
      .filter((write) => record[write.field] !== write.after)
      .map((write) => ({
        kind: 'cell' as const,
        row: indexRef(rowId),
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) appendIndexAction(ops)
  }

  /** Stage one index field. The fields mirror the wire: name/kind are
   *  text (kind folds to lowercase on stage — the wire's vocabulary),
   *  unique toggles through null (first flip stages the live flag's
   *  opposite), parts stage as the cell's free text, invisible walks
   *  the three-state words, comment stages a string over null. */
  function stageIndexField(rowId: number, field: string, value: string | boolean): void {
    const row = indexDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      derivedIndexNames.delete(rowId)
      stageIndexWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'kind') {
      stageIndexWrites(rowId, [{ field, after: String(value).trim().toLowerCase() }])
    } else if (field === 'unique') {
      if (typeof value !== 'boolean') return
      stageIndexWrites(rowId, [{ field, after: value }])
    } else if (field === 'parts') {
      // The diff's field word is "parts"; the row's own property is
      // partsText — the op writes the property.
      const writes: Array<{ field: string; after: unknown }> = [
        { field: 'partsText', after: String(value) },
      ]
      if (derivedIndexNames.has(rowId)) {
        const derived = deriveIndexName(String(value))
        if (derived !== '') writes.push({ field: 'name', after: derived })
      }
      stageIndexWrites(rowId, writes)
    } else if (field === 'invisible') {
      if (value !== 'on' && value !== 'off') return
      stageIndexWrites(rowId, [{ field, after: value }])
    } else if (field === 'comment') {
      stageIndexWrites(rowId, [{ field, after: String(value) }])
    }
  }

  function newIndexRow(): StructureDraftIndex {
    return {
      id: nextIndexRowId.value++,
      origin: null,
      name: '',
      kind: '',
      unique: false,
      partsText: '',
      invisible: '',
      comment: null,
    }
  }

  /** The tail add — the new row appends; the prefix's coordinates
   *  survive (no epoch bump) and the selection rides to the row. */
  function addIndex(): StructureDraftIndex {
    const row = newIndexRow()
    appendIndexAction([{ kind: 'rowAdd', row: indexRef(row.id), entity: row }])
    derivedIndexNames.add(row.id)
    selectedRowId.value = row.id
    return row
  }

  /** The insert-before add: the row lands at the anchor's seat (add
   *  then move — the reducer's two ops); the reshape bumps the epoch
   *  (stored coordinates stop matching). */
  function insertIndexBefore(rowId: number): void {
    const seat = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (seat < 0) return
    const row = newIndexRow()
    appendIndexAction([
      { kind: 'rowAdd', row: indexRef(row.id), entity: row },
      { kind: 'rowMove', row: indexRef(row.id), to: seat },
    ])
    derivedIndexNames.add(row.id)
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** A live row dims reversibly; a brand-new row leaves the view. A
   *  removal reshapes the view — the epoch bumps, and the selection
   *  re-seats at a removed row's place. The gesture's rows share one
   *  action (one undo step). */
  function stageIndexDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    let reshaped = false
    let removedSelectedSeat: number | null = null
    for (const rowId of rowIds) {
      const row = indexDraft.value.find((candidate) => candidate.id === rowId)
      if (!row || row.deleted) continue
      if (row.origin === null) {
        reshaped = true
        if (selectedRowId.value === rowId) {
          removedSelectedSeat = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
        }
      }
      ops.push({ kind: 'rowDelete', row: indexRef(rowId) })
    }
    if (ops.length === 0) return
    appendIndexAction(ops)
    if (!reshaped) return
    structureEpoch.value++
    if (removedSelectedSeat === null) return
    const remaining = indexDraft.value
    selectedRowId.value = remaining[Math.min(removedSelectedSeat, remaining.length - 1)]?.id ?? null
  }

  function stageIndexDelete(rowId: number): void {
    stageIndexDeletes([rowId])
  }

  function unstageIndexDeletes(rowIds: number[]): void {
    const ops: DraftOp<IdentityRowRef<number>>[] = []
    for (const rowId of rowIds) {
      const row = indexDraft.value.find((candidate) => candidate.id === rowId)
      if (row?.deleted === true) ops.push({ kind: 'rowRestore', row: indexRef(rowId) })
    }
    if (ops.length > 0) appendIndexAction(ops)
  }

  function unstageIndexDelete(rowId: number): void {
    unstageIndexDeletes([rowId])
  }

  /** One field's unstage — the draft field returns to the live value
   *  (the three-state words fold to untouched; parts recomposes the
   *  live list). False when there is nothing to return to: a deleted
   *  or brand-new row, or an unknown field. */
  function unstageIndexField(rowId: number, field: string): boolean {
    const row = indexDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted || row.origin === null) return false
    const live = originalIndexes.value.find((candidate) => candidate.name === row.origin)
    if (!live) return false
    if (field === 'name') stageIndexWrites(rowId, [{ field, after: live.name }])
    else if (field === 'kind') stageIndexWrites(rowId, [{ field, after: '' }])
    else if (field === 'unique') stageIndexWrites(rowId, [{ field, after: null }])
    else if (field === 'parts') stageIndexWrites(rowId, [{ field: 'partsText', after: renderIndexParts(live) }])
    else if (field === 'comment') stageIndexWrites(rowId, [{ field, after: null }])
    else return false
    return true
  }

  // --- the local diff (editing marks) ----------------------------------

  /** The payload and the diff both address the target shape — rows
   *  staged for delete leave it (as drops), their draft rows stay for
   *  the eye only. */
  const liveDraft = computed(() => draft.value.filter((row) => !row.deleted))
  const liveIndexDraft = computed(() => indexDraft.value.filter((row) => !row.deleted))

  const changes = computed(() =>
  diffStructure(original.value, liveDraft.value, livePrimaryKey.value),
)
  const indexChanges = computed(() =>
    diffIndexes(originalIndexes.value, liveIndexDraft.value),
  )
  const liveFkDraft = computed(() => fkDraft.value.filter((row) => !row.deleted))
  const fkChanges = computed(() =>
    diffForeignKeys(originalForeignKeys.value, liveFkDraft.value),
  )
  const tableCommentChanged = computed(() => tableComment.value !== originalTableComment.value)
  const dirtyCount = computed(
    () =>
      changes.value.length +
      indexChanges.value.length +
      fkChanges.value.length +
      (tableCommentChanged.value ? 1 : 0),
  )

  /** The intended primary key's member order: the base's claimed rows
   *  first (their order mirrors the live key's — the rows mirror the
   *  table's column order), then the ledger's primary writes in
   *  staging order — a claim moves the member to the tail, a release
   *  removes it. The checkbox marks alone cannot carry order; this
   *  rides the wire's primary_columns. */
  const primaryColumns = computed<string[]>(() => {
    const order: number[] = draftBase.value
      .filter((row) => row.primary && row.origin)
      .map((row) => row.id)
    for (const action of effectiveDraftActions.value) {
      for (const op of action.ops) {
        if (op.kind !== 'cell' || op.field !== 'primary') continue
        const at = order.indexOf(op.row.rowId)
        if (op.after === true) {
          if (at !== -1) order.splice(at, 1)
          order.push(op.row.rowId)
        } else if (at !== -1) {
          order.splice(at, 1)
        }
      }
    }
    const names: string[] = []
    for (const id of order) {
      const row = draft.value.find((candidate) => candidate.id === id)
      if (row?.primary && !row.deleted && !names.includes(row.name)) names.push(row.name)
    }
    return names
  })

  /** Changed fields per draft row id — new rows mark all five fields
   *  (nothing of them is on the server yet). */
  const changedFieldsByRow = computed(() => {
    const marks = new Map<number, Set<StructureField>>()
    for (const change of changes.value) {
      if (change.kind === 'add') {
        marks.set(change.column.id, new Set(['name', 'type', 'nullable', 'default', 'comment']))
      } else if (change.kind === 'modify') {
        marks.set(change.column.id, new Set(change.fields))
      }
    }
    return marks
  })

  /** The live key projection per draft row — the Key column's read-only
   *  marks for rows carrying their own index (UNI/MUL); primary-key
   *  membership is the rows' toggle instead. */
  const keyMarkByRow = computed(() => {
    const marks = new Map<number, string>()
    for (const row of draft.value) {
      if (row.origin === null) continue
      const live = original.value.find((column) => column.name === row.origin)
      marks.set(row.id, live?.column_key ?? '')
    }
    return marks
  })

  const draftPayload = computed<StructureDraftInput>(() => ({
    table_comment: tableComment.value,
    primary_columns: primaryColumns.value,
    columns: liveDraft.value.map((row) => ({
      origin: row.origin ?? '',
      name: row.name,
      type: row.type,
      nullable: row.nullable,
      default: row.default,
      comment: row.comment,
      primary: row.primary,
      auto_increment: row.autoIncrement === 'on' ? 'on' : 'off',
      on_update: row.onUpdate,
      charset: row.charset,
      collation: row.collation,
      invisible: row.invisible === 'on' ? 'on' : 'off',
    })),
    indexes: liveIndexDraft.value.map((row) => ({
      origin: row.origin ?? '',
      name: row.name,
      kind: row.kind,
      unique: row.unique ?? undefined,
      // Unparsable text rides as a bare column name: the server's
      // index_column_missing shows it back in the plan — the cell's
      // text and the bill never disagree silently.
      parts: parseIndexParts(row.partsText) ?? [{ column: row.partsText.trim() }],
      invisible: row.invisible === '' ? undefined : row.invisible,
      comment: row.comment ?? undefined,
    })),
    foreign_keys: liveFkDraft.value.map((row) => {
      // The reference text parses at the boundary; an unparsable text
      // rides its raw shape so the plan's reference_invalid names it.
      const reference = parseReferenceText(row.referenceText)
      return {
        origin: row.origin ?? '',
        name: row.name,
        columns: row.columns,
        ref_table: reference?.table ?? row.referenceText.trim(),
        ref_columns: reference?.columns ?? [],
        on_update: row.onUpdate,
        on_delete: row.onDelete,
      }
    }),
  }))

  // --- the server plan (the real statements) --------------------------

  const plan = ref<StructurePlan | null>(null)
  const planError = ref<RpcError | null>(null)
  const planning = ref(false)
  let planTimer: ReturnType<typeof setTimeout> | undefined
  let planSequence = 0

  async function requestPlan(): Promise<void> {
    const payload = draftPayload.value
    const sequence = ++planSequence
    planning.value = true
    try {
      const result = await planStructure({
        connection_id: tab.connectionId,
        schema: tab.schema,
        table: tab.table,
        ...payload,
      })
      if (sequence !== planSequence) return // a newer draft superseded this answer
      plan.value = result
      planError.value = null
    } catch (cause) {
      if (sequence !== planSequence) return
      plan.value = null
      planError.value = cause instanceof RpcError ? cause : null
    } finally {
      if (sequence === planSequence) planning.value = false
    }
  }

  // --- plan hold: a continuous gesture (the drag reorder) mutates the
  // draft many times in a row — replanning per swap would fire one
  // server round-trip per swap and churn the
  // SQL band mid-gesture. Held, the band keeps the pre-gesture plan
  // marked as updating (the commit button is disabled while planning);
  // released, one debounced replan covers the whole gesture. ---
  let planHeld = false
  let heldDirty = false

  function holdPlan(): void {
    planHeld = true
    heldDirty = false
    // An edit scheduled a replan right before the gesture took hold —
    // the hold's whole point is that nothing fires mid-gesture.
    if (planTimer !== undefined) {
      clearTimeout(planTimer)
      planTimer = undefined
    }
    planning.value = true // the visible plan no longer matches the draft
  }

  function releasePlan(): void {
    if (!planHeld) return
    planHeld = false
    if (!heldDirty) {
      planning.value = false // a click on the grip changed nothing
      return
    }
    if (dirtyCount.value === 0) {
      plan.value = null
      planError.value = null
      planning.value = false
      planSequence++
      return
    }
    if (planTimer !== undefined) clearTimeout(planTimer)
    planTimer = setTimeout(() => void requestPlan(), PLAN_DEBOUNCE_MS)
  }

  watch([draft, indexDraft, fkDraft, tableComment], () => {
    if (dirtyCount.value === 0) {
      plan.value = null
      planError.value = null
      planning.value = false
      planSequence++
      if (planTimer !== undefined) clearTimeout(planTimer)
      return
    }
    if (planHeld) {
      heldDirty = true // the release replans once; the gesture owns the timing
      return
    }
    if (planTimer !== undefined) clearTimeout(planTimer)
    planTimer = setTimeout(() => void requestPlan(), PLAN_DEBOUNCE_MS)
  }, { deep: true })
  onScopeDispose(() => {
    if (planTimer !== undefined) clearTimeout(planTimer)
    planSequence++
  })

  // --- the apply flow ---------------------------------------------------

  const applying = ref(false)
  const applyQueryId = ref('')

  /** Run the reviewed plan — the snapshot the review showed, so a
   *  replan landing mid-review cannot swap what runs. Errors (drift,
   *  cancellation, transport) propagate to the caller. */
  async function applyPlan(reviewed: StructurePlan): Promise<StructureApplyResult> {
    applying.value = true
    applyQueryId.value = uuid()
    try {
      return await applyStructure({
        connection_id: tab.connectionId,
        schema: tab.schema,
        table: tab.table,
        confirm_hash: reviewed.confirm_hash,
        query_id: applyQueryId.value,
        ...draftPayload.value,
      })
    } finally {
      applying.value = false
    }
  }

  async function cancelApply(): Promise<void> {
    if (applyQueryId.value === '') return
    try {
      await cancelQuery(applyQueryId.value)
    } catch {
      // best-effort: the run may have finished between click and here
    }
  }

  return {
    loading,
    error,
    load,
    reload,
    draft,
    original,
    tableComment,
    indexDraft,
    originalIndexes,
    originalForeignKeys,
    fkDraft,
    selectedRowId,
    selectedRow,
    stageField,
    stageTypeParams,
    stageIndexField,
    stageForeignKeyField,
    addColumn,
    insertColumnBefore,
    addIndex,
    insertIndexBefore,
    stageIndexDelete,
    stageIndexDeletes,
    unstageIndexDelete,
    unstageIndexDeletes,
    unstageIndexField,
    addForeignKey,
    insertForeignKeyBefore,
    stageForeignKeyDelete,
    stageForeignKeyDeletes,
    unstageForeignKeyDelete,
    unstageForeignKeyDeletes,
    unstageForeignKeyField,
    stageDelete,
    stageDeletes,
    unstageDelete,
    unstageDeletes,
    moveRow,
    moveRowTo,
    unstageField,
    resetAll,
    changes,
    indexChanges,
    fkChanges,
    dirtyCount,
    primaryColumns,
    changedFieldsByRow,
    keyMarkByRow,
    livePrimaryKey,
    structureEpoch,
    runGesture,
    beginGesture,
    endGesture,
    undoFields,
    undoIndexes,
    undoForeignKeys,
    redoFields,
    redoIndexes,
    redoForeignKeys,
    canUndoFields,
    canUndoIndexes,
    canUndoForeignKeys,
    canRedoFields,
    canRedoIndexes,
    canRedoForeignKeys,
    plan,
    planError,
    planning,
    holdPlan,
    releasePlan,
    applyPlan,
    applying,
    cancelApply,
  }
}
