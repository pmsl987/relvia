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
import { uuid } from '@/lib/id'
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
const PLAN_DEBOUNCE_MS = 150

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
  const draft = ref<StructureDraftColumn[]>([])
  const indexDraft = ref<StructureDraftIndex[]>([])
  const tableComment = ref('')
  const nextRowId = ref(1)
  const nextIndexRowId = ref(1)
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
    draft.value = draftFromColumns(original.value)
    nextRowId.value = original.value.length + 1
    tableComment.value = originalTableComment.value
    selectedRowId.value = draft.value[0]?.id ?? null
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
    indexDraft.value = draftFromIndexes(originalIndexes.value)
    indexRowIdByName.clear()
    for (const row of indexDraft.value) indexRowIdByName.set(row.name, row.id)
    derivedIndexNames.clear()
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
      rebuildDraft()
      rebuildIndexDraft()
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
      row.nullable = nullable
      return
    }
    if (field === 'primary') {
      if (typeof value !== 'boolean') return
      row.primary = value
      return
    }
    // The default field carries null and the empty string as distinct
    // states — the cell's vocabulary layer (mysqlDefaults) folds text
    // before staging; the value lands here as given.
    if (field === 'default') {
      row.default = typeof value === 'string' ? value : null
      return
    }
    if (field === 'type') {
      // A Type-cell commit: the incoming text (a bare family head, or
      // a whole type) composes against the row's stash — the outgoing
      // family's parameters park, the incoming family's restore or
      // fill. Both sides of the swap sync to the stash.
      const stash = stashOfRow(rowId)
      const before = splitTypeText(row.type)
      row.type = withTypeHeadStashed(String(value ?? ''), (family) => stash.get(family))
      const after = splitTypeText(row.type)
      stash.set(familyWordOf(before.head), before.params)
      stash.set(familyWordOf(after.head), after.params)
      return
    }
    const text = typeof value === 'string' ? value : value == null ? '' : String(value)
    if (field === 'name') row.name = text.trim()
    else if (field === 'comment') row.comment = text
    else if (field === 'auto_increment') {
      if (value === 'on' || value === 'off') row.autoIncrement = value
    } else if (field === 'invisible') {
      if (value === 'on' || value === 'off') row.invisible = value
    } else if (field === 'on_update') {
      row.onUpdate = text
    } else if (field === 'charset') {
      // The form stages the pair through the one field: a staged
      // charset text carries "charset" or "charset:collation" — the
      // empty string hands the pair back to the table default.
      const [charsetPart, collationPart] = text.split(':')
      row.charset = charsetPart ?? ''
      row.collation = collationPart ?? ''
    }
  }

  /** A Value-cell commit: the parameters compose onto the current
   *  head directly — an explicit clear is intent, so the stash learns
   *  it (a later head re-pick restores the cleared state, not the
   *  mainstream fill). */
  function stageTypeParams(rowId: number, text: string): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    row.type = withTypeParams(row.type, text)
    const after = splitTypeText(row.type)
    stashOfRow(rowId).set(familyWordOf(after.head), after.params)
  }

  function addColumn(): void {
    const row: StructureDraftColumn = {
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
    draft.value.push(row)
    selectedRowId.value = row.id
  }

  /** Stage the delete: a live column stays in the draft, dimmed and
   *  inert (the data grid's staged-delete mind — reversible until the
   *  apply), and leaves the payload as a drop; a brand-new row is
   *  deleted outright (nothing of it is on the server). The bill's
   *  data-loss tier and its table-name ritual are the guard — every
   *  row drops, primary keys and generated columns included. */
  function stageDelete(rowId: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = draft.value[index]
    if (row.deleted) return
    if (row.origin === null) {
      draft.value.splice(index, 1)
      structureEpoch.value++
      if (selectedRowId.value === rowId) {
        selectedRowId.value = draft.value[Math.min(index, draft.value.length - 1)]?.id ?? null
      }
      return
    }
    row.deleted = true
  }

  /** Stage the delete over a spanning selection — same per-row rules
   *  as stageDelete. */
  function stageDeletes(rowIds: number[]): void {
    for (const rowId of rowIds) stageDelete(rowId)
  }

  /** Undo a staged delete — the row rejoins the payload unchanged. */
  function unstageDelete(rowId: number): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (row) row.deleted = false
  }

  /** Undo staged deletes over a spanning selection. */
  function unstageDeletes(rowIds: number[]): void {
    for (const rowId of rowIds) unstageDelete(rowId)
  }

  /** Insert a fresh row above the addressed one (the tail-add verb's
   *  positional sibling; the plan places adds by draft order). */
  function insertColumnBefore(rowId: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row: StructureDraftColumn = {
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
    draft.value.splice(index, 0, row)
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** Move one row one seat up or down. The plan reads the draft's
   *  order as the intended column order (AFTER/FIRST clauses). */
  function moveRow(rowId: number, direction: -1 | 1): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= draft.value.length) return
    const [row] = draft.value.splice(index, 1)
    draft.value.splice(target, 0, row)
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** Seat one row at an arbitrary index — the drag grip's landing.
   *  Clamped; a no-op when the row already sits there. */
  function moveRowTo(rowId: number, targetIndex: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const target = Math.max(0, Math.min(targetIndex, draft.value.length - 1))
    if (target === index) return
    const [row] = draft.value.splice(index, 1)
    draft.value.splice(target, 0, row)
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** Revert one row to the server's shape: a staged delete lifts
   *  first, a live column's five attributes reset and the row goes
   *  home to its original seat; a new row vanishes (it never existed
   *  server-side). */
  function revertRow(rowId: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = draft.value[index]
    if (row.deleted) {
      unstageDelete(rowId)
      return
    }
    if (row.origin === null) {
      stageDelete(rowId)
      return
    }
    const live = original.value.find((column) => column.name === row.origin)
    if (!live) return
    paramStashByRow.delete(rowId) // the row goes home — its exploration memory goes with it
    const [moved] = draft.value.splice(index, 1)
    moved.name = live.name
    moved.type = live.type
    moved.nullable = live.nullable
    moved.default = live.default ?? null
    moved.comment = live.comment
    moved.primary = livePrimaryKey.value.includes(live.name)
    // Home seat: right after the nearest earlier original column still
    // in the draft (a full revert restores the server's ordinal).
    const homeIndex = original.value.findIndex((column) => column.name === row.origin)
    let insertAt = 0
    for (let scan = homeIndex - 1; scan >= 0; scan--) {
      const prevSeat = draft.value.findIndex(
        // The payload skips staged-deleted rows; anchoring on one would
        // seat the row differently than the plan reads it.
        (candidate) => candidate.origin === original.value[scan].name && !candidate.deleted,
      )
      if (prevSeat >= 0) {
        insertAt = prevSeat + 1
        break
      }
    }
    draft.value.splice(insertAt, 0, moved)
    selectedRowId.value = rowId
    structureEpoch.value++
  }

  function resetAll(): void {
    rebuildDraft()
    rebuildIndexDraft()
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

  /** Stage one index field. The fields mirror the wire: name/kind are
   *  text (kind folds to lowercase on stage — the wire's vocabulary),
   *  unique toggles through null (first flip stages the live flag's
   *  opposite), parts stage as the cell's free text, invisible walks
   *  the three-state words, comment stages a string over null. */
  function stageIndexField(rowId: number, field: string, value: string | boolean): void {
    const row = indexDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      row.name = String(value).trim()
      derivedIndexNames.delete(rowId)
    } else if (field === 'kind') {
      row.kind = String(value).trim().toLowerCase()
    } else if (field === 'unique') {
      if (typeof value !== 'boolean') return
      row.unique = value
    } else if (field === 'parts') {
      row.partsText = String(value)
      if (derivedIndexNames.has(rowId)) {
        const derived = deriveIndexName(row.partsText)
        if (derived !== '') row.name = derived
      }
    } else if (field === 'invisible') {
      if (value === 'on' || value === 'off') row.invisible = value
    } else if (field === 'comment') {
      row.comment = String(value)
    }
  }

  function addIndex(): void {
    const row: StructureDraftIndex = {
      id: nextIndexRowId.value++,
      origin: null,
      name: '',
      kind: '',
      unique: false,
      partsText: '',
      invisible: '',
      comment: null,
    }
    indexDraft.value.push(row)
    derivedIndexNames.add(row.id)
    selectedRowId.value = row.id
  }

  function insertIndexBefore(rowId: number): void {
    const index = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row: StructureDraftIndex = {
      id: nextIndexRowId.value++,
      origin: null,
      name: '',
      kind: '',
      unique: false,
      partsText: '',
      invisible: '',
      comment: null,
    }
    indexDraft.value.splice(index, 0, row)
    derivedIndexNames.add(row.id)
    selectedRowId.value = row.id
    structureEpoch.value++
  }

  /** Same mind as the column face: a live index stays dimmed and
   *  reversible until the apply; a brand-new row is deleted outright. */
  function stageIndexDelete(rowId: number): void {
    const index = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = indexDraft.value[index]
    if (row.deleted) return
    if (row.origin === null) {
      indexDraft.value.splice(index, 1)
      structureEpoch.value++
      return
    }
    row.deleted = true
  }

  function unstageIndexDelete(rowId: number): void {
    const row = indexDraft.value.find((candidate) => candidate.id === rowId)
    if (row) row.deleted = false
  }

  /** Revert one index row: a staged delete lifts, a live row resets
   *  to the server's shape, a new row vanishes. */
  function revertIndexRow(rowId: number): void {
    const index = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = indexDraft.value[index]
    if (row.deleted) {
      unstageIndexDelete(rowId)
      return
    }
    if (row.origin === null) {
      stageIndexDelete(rowId)
      return
    }
    const live = originalIndexes.value.find((candidate) => candidate.name === row.origin)
    if (!live) return
    row.name = live.name
    row.kind = ''
    row.unique = null
    row.partsText = renderIndexParts(live)
    row.invisible = ''
    row.comment = null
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
  const tableCommentChanged = computed(() => tableComment.value !== originalTableComment.value)
  const dirtyCount = computed(
    () => changes.value.length + indexChanges.value.length + (tableCommentChanged.value ? 1 : 0),
  )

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

  watch([draft, indexDraft, tableComment], () => {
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
    selectedRowId,
    selectedRow,
    stageField,
    stageTypeParams,
    stageIndexField,
    addColumn,
    insertColumnBefore,
    addIndex,
    insertIndexBefore,
    stageIndexDelete,
    unstageIndexDelete,
    revertIndexRow,
    stageDelete,
    stageDeletes,
    unstageDelete,
    unstageDeletes,
    moveRow,
    moveRowTo,
    revertRow,
    resetAll,
    changes,
    indexChanges,
    dirtyCount,
    changedFieldsByRow,
    keyMarkByRow,
    livePrimaryKey,
    structureEpoch,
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
