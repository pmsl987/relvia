/**
 * The structure tab's editing state: the whole-table draft staged from
 * the current columns, the local diff that drives the editing marks, the
 * debounced plan that renders the real statements server-side, and
 * the apply flow's lifecycle. The host component owns the surface;
 * this owns the buffer, mirroring useTableEdit's lifecycle shape.
 *
 * The five ledgers (fields / indexes / foreign keys / checks /
 * triggers) each hold one useDraftLedger session — the log mechanics,
 * the epoch, and the tab's own row selection live in the session, one
 * set per grid instance.
 */

import { computed, onScopeDispose, ref, watch } from 'vue'
import { cancelQuery } from '@/api/query'
import {
  fetchColumns,
  fetchTableInfo,
  invalidateColumns,
  type CheckMeta,
  type ColumnMeta,
  type ForeignKeyMeta,
  type IndexMeta,
  type TriggerMeta,
} from '@/api/metadata'
import {
  applyStructure,
  planStructure,
  readStructure,
  type StructureApplyResult,
  type StructureDraftInput,
  type StructurePlan,
  type StructureSnapshot,
} from '@/api/structure'
import { RpcError } from '@/api/rpc'
import { uuid } from '@/lib/id'
import type { TableOptionField } from '@/components/grid/draft/ledger'
import { parseReferenceText } from '@/lib/parseReference'
import { diffForeignKeys, type StructureDraftForeignKey } from '@/lib/foreignKeyDiff'
import { diffChecks, type StructureDraftCheck } from '@/lib/checkDiff'
import { diffTriggers, type StructureDraftTrigger } from '@/lib/triggerDiff'
import { FK_ACTION_STAGED_WORDS, sameActionWords } from '@/lib/foreignKeyActions'
import {
  suggestCheckName,
  suggestForeignKeyName,
  suggestIndexName,
  suggestTriggerName,
} from '@/lib/nameSuggestions'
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
import { useDraftLedger } from './useDraftLedger'

/** Milliseconds a quiet draft waits before asking for a plan. */
export const PLAN_DEBOUNCE_MS = 150

export function useStructureEdit(tab: {
  connectionId: string
  schema: string
  table: string
}) {
  // --- the current snapshot and the draft staged from it ----------------

  const original = ref<ColumnMeta[]>([])
  const originalTableComment = ref('')
  /** The current table options (the options form's baseline); the comment
   *  rides its own ref — its shape shipped first. Row format keeps the
   *  catalog's own casing ("Dynamic"); comparisons fold case. */
  const originalTableOptions = ref<Record<TableOptionField, string>>({
    engine: '', charset: '', collation: '', rowFormat: '', autoIncrement: '',
  })
  /** The current primary key's member columns in key order, resolved
   *  from the table's indexes; empty when the table has none. */
  const currentPrimaryKey = ref<string[]>([])
  /** The current secondary indexes (PRIMARY excluded — the columns grid's
   *  key marks carry it); the index grid's diff baseline. */
  const originalIndexes = ref<IndexMeta[]>([])
  /** The current foreign key constraints; the foreign keys section's
   *  read baseline (its edits stage as their own batch). */
  const originalForeignKeys = ref<ForeignKeyMeta[]>([])
  /** The current check constraints; the checks section's read baseline
   *  (its edits stage as their own batch). */
  const originalChecks = ref<CheckMeta[]>([])
  /** The current triggers; the triggers section's read baseline (its
   *  edits stage as their own batch). */
  const originalTriggers = ref<TriggerMeta[]>([])
  /** The plan-grade snapshot the page loaded, held verbatim: the diff
   *  base of every plan and apply, and the table's identity on the
   *  wire. A reload replaces it whole. */
  const snapshot = ref<StructureSnapshot | null>(null)

  // --- the three ledger sessions ---------------------------------------
  // New rows whose name still shows the suggested name — the first
  // user edit of the name retires it; a material edit re-suggests
  // while the row stays untouched. Checks skip the follow: their
  // name types at creation and carries no later material.

  const fieldsLedger = useDraftLedger<StructureDraftColumn>()
  const indexLedger = useDraftLedger<StructureDraftIndex>()
  const fkLedger = useDraftLedger<StructureDraftForeignKey>()
  const checksLedger = useDraftLedger<StructureDraftCheck>()
  const triggersLedger = useDraftLedger<StructureDraftTrigger>()
  const derivedIndexNames = new Set<number>()
  const derivedFkNames = new Set<number>()
  const derivedTriggerNames = new Set<number>()

  const draft = fieldsLedger.rows
  const indexDraft = indexLedger.rows
  const fkDraft = fkLedger.rows
  const checkDraft = checksLedger.rows
  const triggerDraft = triggersLedger.rows

  const nextRowId = ref(1)
  const nextIndexRowId = ref(1)
  const nextFkRowId = ref(1)
  const nextCheckRowId = ref(1)
  const nextTriggerRowId = ref(1)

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
      primary: currentPrimaryKey.value.includes(column.name),
      // The rare attributes stage as undefined = untouched: the form's
      // first paint reads the current column (through the host's stand-in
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
    paramStashByRow.clear()
    nextRowId.value = original.value.length + 1
    fieldsLedger.reset(draftFromColumns(original.value))
  }

  /** The index grid's draft staged from the current secondary indexes
   *  (PRIMARY excluded). The parts cell stages as free text — the
   *  parts' rendered spelling (column, prefix, desc, expression). */
  function draftFromIndexes(indexes: IndexMeta[]): StructureDraftIndex[] {
    return indexes
      .filter((index) => index.name !== 'PRIMARY')
      .map((index) => ({
        id: nextIdForIndex(index.name),
        origin: index.name,
        name: index.name,
        kind: '', // untouched — the current kind carries
        unique: null,
        partsText: renderIndexParts(index),
        invisible: '',
        comment: null,
      }))
  }

  /** Render one existing index's parts into the parts cell's text form.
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
    // The name-keyed ids consult the existing map during the build —
    // stable ids across reloads — then the map repopulates from it.
    const base = draftFromIndexes(originalIndexes.value)
    indexRowIdByName.clear()
    for (const row of base) indexRowIdByName.set(row.name, row.id)
    derivedIndexNames.clear()
    indexLedger.reset(base)
  }

  /** The foreign keys section's draft staged from the current constraint
   *  aggregates. The reference cell stages as free text — the
   *  reference's rendered spelling `table(col, col)`; the actions
   *  stage as the staged words ('' carries the current value). */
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
    const base = draftFromForeignKeys(originalForeignKeys.value)
    fkRowIdByName.clear()
    for (const row of base) fkRowIdByName.set(row.name, row.id)
    derivedFkNames.clear()
    fkLedger.reset(base)
  }

  /** The checks section's draft staged from the current constraints. The
   *  condition stages verbatim (the server's own spelling); enforced
   *  stages null = untouched. */
  function draftFromChecks(constraints: CheckMeta[]): StructureDraftCheck[] {
    return constraints.map((constraint) => ({
      id: nextIdForCheck(constraint.name),
      origin: constraint.name,
      name: constraint.name,
      expression: constraint.expression,
      enforced: null,
    }))
  }

  const checkRowIdByName = new Map<string, number>()
  function nextIdForCheck(name: string): number {
    const known = checkRowIdByName.get(name)
    if (known !== undefined) return known
    const id = nextCheckRowId.value++
    checkRowIdByName.set(name, id)
    return id
  }

  function rebuildCheckDraft(): void {
    const base = draftFromChecks(originalChecks.value)
    checkRowIdByName.clear()
    for (const row of base) checkRowIdByName.set(row.name, row.id)
    checksLedger.reset(base)
  }

  /** The triggers section's draft staged from the current triggers. The
   *  body stages verbatim (the server's own spelling); the words
   *  stage as the current words. */
  function draftFromTriggers(triggers: TriggerMeta[]): StructureDraftTrigger[] {
    return triggers.map((trigger) => ({
      id: nextIdForTrigger(trigger.name),
      origin: trigger.name,
      name: trigger.name,
      timing: trigger.timing,
      event: trigger.event,
      body: trigger.body,
    }))
  }

  const triggerRowIdByName = new Map<string, number>()
  function nextIdForTrigger(name: string): number {
    const known = triggerRowIdByName.get(name)
    if (known !== undefined) return known
    const id = nextTriggerRowId.value++
    triggerRowIdByName.set(name, id)
    return id
  }

  function rebuildTriggerDraft(): void {
    const base = draftFromTriggers(originalTriggers.value)
    triggerRowIdByName.clear()
    for (const row of base) triggerRowIdByName.set(row.name, row.id)
    derivedTriggerNames.clear()
    triggersLedger.reset(base)
  }

  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    try {
      // The comment comes from the table info (fetchColumns carries no
      // table-level attributes). The snapshot is a third read: the
      // plan's base needs fields the display reads do not carry (the
      // primary key's member order, spatial SRIDs), so it comes from
      // the server's own read instead of a rebuild from the display
      // shape.
      const [columns, info, structure] = await Promise.all([
        fetchColumns(tab.connectionId, tab.schema, tab.table),
        fetchTableInfo(tab.connectionId, tab.schema, tab.table),
        // A failed snapshot read degrades to browsing only: planning
        // needs it, the display grids do not — a read-only visit must
        // survive a plan-grade catalog read failing. The refusal
        // surfaces at the first plan.
        readStructure({ connection_id: tab.connectionId, schema: tab.schema, table: tab.table })
          .catch(() => null),
      ])
      original.value = columns
      snapshot.value = structure
      planDraft.value = null // a fresh base invalidates any reviewed plan
      const property = (name: string): string =>
        info.properties.find((candidate) => candidate.name === name)?.value ?? ''
      originalTableComment.value = property('Comment')
      originalTableOptions.value = {
        engine: property('Engine'),
        charset: property('Charset'),
        collation: property('Collation'),
        rowFormat: property('Row format'),
        autoIncrement: property('Auto increment'),
      }
      const pkIndex = info.indexes.find((index) => index.name === 'PRIMARY')
      currentPrimaryKey.value = pkIndex ? pkIndex.columns : []
      originalIndexes.value = info.indexes
      originalForeignKeys.value = info.foreign_key_constraints ?? []
      originalChecks.value = info.check_constraints ?? []
      originalTriggers.value = info.triggers ?? []
      rebuildDraft()
      rebuildIndexDraft()
      rebuildFkDraft()
      rebuildCheckDraft()
      rebuildTriggerDraft()
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      loading.value = false
    }
  }

  /** Refetch after an apply changed the current shape; the draft rebuilds
   *  on what the apply actually changed. */
  async function reload(): Promise<void> {
    invalidateColumns(tab.connectionId, tab.schema, tab.table)
    await load()
  }

  // --- staging verbs ---------------------------------------------------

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
        row: { kind: 'identity' as const, rowId },
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) fieldsLedger.append(ops)
  }

  /** The comment's ledger entry: consecutive writes merge into the
   *  tail action — one typing run is one gesture. The merged tail is
   *  a rewrite of committed content and clears the redo side like any
   *  other commit. */
  function stageTableComment(text: string): void {
    const log = fieldsLedger.actions.value
    const tail = log[log.length - 1]
    if (tail && tail.ops.length === 1 && tail.ops[0].kind === 'tableComment') {
      fieldsLedger.replaceTail({ ops: [{ kind: 'tableComment', after: text }] })
      return
    }
    fieldsLedger.append([{ kind: 'tableComment', after: text }])
  }

  const tableComment = computed({
    get: () => {
      let comment = originalTableComment.value
      for (const action of fieldsLedger.actions.value) {
        for (const op of action.ops) if (op.kind === 'tableComment') comment = op.after
      }
      return comment
    },
    set: (text: string) => stageTableComment(text),
  })

  /** One table option's ledger entry, the comment's own shape: writes
   *  of the same field merge into the tail action (one editing run is
   *  one undo step). The value stages as typed — trimming at the
   *  keystroke would eat a space mid-word in the free-text rows —
   *  except row format, whose closed list always stages the canonical
   *  upper-case word. A charset may carry its collation as
   *  "charset:collation" (the column charset's pair-split precedent)
   *  so one gesture stages the pair. */
  function stageTableOption(field: TableOptionField, text: string): void {
    const writes: Array<{ kind: 'tableOption'; field: TableOptionField; after: string }> = []
    if (field === 'charset' && text.includes(':')) {
      const [charset, collation] = text.split(':', 2)
      writes.push({ kind: 'tableOption', field: 'charset', after: charset.trim() })
      if (collation.trim() !== '') {
        writes.push({ kind: 'tableOption', field: 'collation', after: collation.trim() })
      }
    } else {
      writes.push({
        kind: 'tableOption',
        field,
        after: field === 'rowFormat' ? text.trim().toUpperCase() : text,
      })
    }
    const log = fieldsLedger.actions.value
    const tail = log[log.length - 1]
    if (tail && tail.ops.length === 1 && tail.ops[0].kind === 'tableOption' &&
      tail.ops[0].field === writes[0].field && writes.length === 1) {
      fieldsLedger.replaceTail({ ops: writes })
      return
    }
    fieldsLedger.append(writes)
  }

  /** One option's draft view: the log's last write for the field over
   *  the current baseline (an untouched field reads its current value). */
  function tableOptionOf(field: TableOptionField) {
    return computed({
      get: () => {
        let value = originalTableOptions.value[field]
        for (const action of fieldsLedger.actions.value) {
          for (const op of action.ops) {
            if (op.kind === 'tableOption' && op.field === field) value = op.after
          }
        }
        return value
      },
      set: (text: string) => stageTableOption(field, text),
    })
  }
  const tableEngine = tableOptionOf('engine')
  const tableCharset = tableOptionOf('charset')
  const tableCollation = tableOptionOf('collation')
  const tableRowFormat = tableOptionOf('rowFormat')
  const tableAutoIncrement = tableOptionOf('autoIncrement')

  /** The staged options' drift from the baseline — the dirty count's
   *  options term and the payload's send rule share it. Engine and
   *  row format fold case (the catalog's own casing drifts:
   *  "InnoDB", "Dynamic"); the counter compares by value, so "003"
   *  echoes "3". */
  const tableOptionValues = computed<Record<TableOptionField, string>>(() => ({
    engine: tableEngine.value,
    charset: tableCharset.value,
    collation: tableCollation.value,
    rowFormat: tableRowFormat.value,
    autoIncrement: tableAutoIncrement.value,
  }))

  function tableOptionDrifted(field: TableOptionField, value: string): boolean {
    const staged = value.trim()
    const live = originalTableOptions.value[field].trim()
    if (field === 'engine' || field === 'rowFormat') {
      return staged.toLowerCase() !== live.toLowerCase()
    }
    if (field === 'autoIncrement' && staged !== '' && live !== '') {
      const stagedCounter = Number.parseInt(staged, 10)
      const currentCounter = Number.parseInt(live, 10)
      if (stagedCounter > 0 && currentCounter > 0) return stagedCounter !== currentCounter
    }
    return staged !== live
  }

  const tableOptionChangedCount = computed(() => {
    let count = 0
    for (const field of Object.keys(tableOptionValues.value) as TableOptionField[]) {
      if (tableOptionDrifted(field, tableOptionValues.value[field])) count++
    }
    return count
  })

  /** One option's outbound value: absent when it still equals the
   *  baseline (the wire's untouched form), else the trimmed word —
   *  row format in its canonical upper case. */
  function tableOptionPayload(field: TableOptionField): string | undefined {
    const value = tableOptionValues.value[field]
    if (!tableOptionDrifted(field, value)) return undefined
    return field === 'rowFormat' ? value.trim().toUpperCase() : value.trim()
  }

  function stageField(rowId: number, field: StructureField, value: string | boolean | null): void {
    const row = draft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'nullable') {
      // Booleans arrive from the column's checkbox (the nullable
      // value itself); text arrives only as structured paste, and the
      // two word sets map differently — the server's YES/NO speaks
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
    // states — the cell's word-to-state layer (mysqlDefaults) converts
    // text before staging; the value arrives here as given.
    if (field === 'default') {
      stageWrites(rowId, [{ field: 'default', after: typeof value === 'string' ? value : null }])
      return
    }
    if (field === 'type') {
      // Blank text is not an edit here: the wire reads an empty type
      // on a claimed row as carry-current, and the Type cell has no
      // clear verb for the same reason. Staging it would blank the
      // cells over a draft the diff and the plan both call unchanged.
      // The editor's empty commit and a paste's empty cell both land
      // here.
      const text = String(value ?? '')
      if (text.trim() === '') return
      // A Type-cell commit: the incoming text (a bare family head, or
      // a whole type) composes against the row's stash — the outgoing
      // family's parameters park, the incoming family's restore or
      // fill. Both sides of the swap sync to the stash.
      const stash = stashOfRow(rowId)
      const before = splitTypeText(row.type)
      const next = withTypeHeadStashed(text, (family) => stash.get(family))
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
   *  survive (no epoch bump) and the selection moves to the row. */
  function addColumn(): StructureDraftColumn {
    return fieldsLedger.appendRow(newColumnRow())
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position (add then move — the reducer's two ops); the reshape
   *  bumps the epoch. */
  function insertColumnBefore(rowId: number): void {
    const index = draft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    fieldsLedger.insertRowAt(newColumnRow(), index)
  }

  /** One field's unstage for the columns grid — the draft field
   *  returns to the current column's value. False when there is nothing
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
    rebuildCheckDraft()
    rebuildTriggerDraft()
  }

  // --- the foreign keys section's staging verbs -------------------------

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
        row: { kind: 'identity' as const, rowId },
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) fkLedger.append(ops)
  }

  /** Stage one foreign key field. The field words are the draft row's
   *  own property names (the merge writes them verbatim); reference
   *  stages through referenceText, the actions stage the staged word
   *  unless it reads as the current value's synonym — then '' (the
   *  buffer records edits, not spellings). */
  function stageForeignKeyField(rowId: number, field: string, value: string | string[]): void {
    const row = fkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      derivedFkNames.delete(rowId)
      stageFkWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'columns') {
      const writes: Array<{ field: string; after: unknown }> = [{ field, after: value }]
      const derived = suggestForeignKeyName(Array.isArray(value) ? value : [], row.referenceText)
      if (derivedFkNames.has(rowId) && derived !== '') writes.push({ field: 'name', after: derived })
      stageFkWrites(rowId, writes)
    } else if (field === 'reference') {
      const referenceText = String(value).trim()
      const writes: Array<{ field: string; after: unknown }> = [
        { field: 'referenceText', after: referenceText },
      ]
      const derived = suggestForeignKeyName(row.columns, referenceText)
      if (derivedFkNames.has(rowId) && derived !== '') writes.push({ field: 'name', after: derived })
      stageFkWrites(rowId, writes)
    } else if (field === 'on_update' || field === 'on_delete') {
      const word = String(value).trim().toLowerCase()
      const property = field === 'on_update' ? 'onUpdate' : 'onDelete'
      if (!FK_ACTION_STAGED_WORDS.has(word)) {
        stageFkWrites(rowId, [{ field: property, after: '' }])
        return
      }
      const live = originalForeignKeys.value.find((constraint) => constraint.name === row.origin)
      const currentWord = field === 'on_update' ? live?.on_update : live?.on_delete
      stageFkWrites(rowId, [
        { field: property, after: currentWord !== undefined && sameActionWords(currentWord, word) ? '' : word },
      ])
    }
  }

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

  /** The tail add — the new row appends; its name follows the staged
   *  columns and reference until the name itself is edited. */
  function addForeignKey(): StructureDraftForeignKey {
    const row = fkLedger.appendRow(newForeignKeyRow(), false)
    derivedFkNames.add(row.id)
    return row
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position; the reshape bumps the epoch. */
  function insertForeignKeyBefore(rowId: number): void {
    const index = fkDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = fkLedger.insertRowAt(newForeignKeyRow(), index, false)
    derivedFkNames.add(row.id)
  }

  /** One field's unstage — the staged value returns to the current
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

  // --- the checks section's staging verbs -------------------------------

  /** One gesture's cell writes as one action; fields already carrying
   *  their value drop out (a no-op gesture costs no undo step). */
  function stageCheckWrites(rowId: number, writes: Array<{ field: string; after: unknown }>): void {
    const row = checkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row) return
    const record = row as unknown as Record<string, unknown>
    const ops = writes
      .filter((write) => record[write.field] !== write.after)
      .map((write) => ({
        kind: 'cell' as const,
        row: { kind: 'identity' as const, rowId },
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) checksLedger.append(ops)
  }

  /** Stage one check field. Name and expression stage trimmed text;
   *  enforced stages the boolean (null is the untouched word, the
   *  unstage verb's alone — a checkbox never stages it). */
  function stageCheckField(rowId: number, field: string, value: string | boolean): void {
    const row = checkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      stageCheckWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'expression') {
      stageCheckWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'enforced') {
      if (typeof value !== 'boolean') return
      stageCheckWrites(rowId, [{ field, after: value }])
    }
  }

  function newCheckRow(): StructureDraftCheck {
    // The check carries no naming material beyond the table, so the
    // suggestion types at creation: the server's own auto-name shape,
    // numbered past the names in use (a dropped row's is free again).
    const existing = [
      ...originalChecks.value.map((constraint) => constraint.name),
      ...checkDraft.value.filter((row) => !row.deleted && row.name !== '').map((row) => row.name),
    ]
    return {
      id: nextCheckRowId.value++,
      origin: null,
      name: suggestCheckName(snapshot.value?.table ?? '', existing),
      expression: '',
      enforced: null,
    }
  }

  /** The tail add — the new row appends with its suggested name. */
  function addCheck(): StructureDraftCheck {
    return checksLedger.appendRow(newCheckRow(), false)
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position; the reshape bumps the epoch. */
  function insertCheckBefore(rowId: number): void {
    const index = checkDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    checksLedger.insertRowAt(newCheckRow(), index, false)
  }

  /** One field's unstage — the staged value returns to the current
   *  constraint's (enforced returns to null, the untouched word).
   *  False when there is nothing to return to. */
  function unstageCheckField(rowId: number, field: string): boolean {
    const row = checkDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted || row.origin === null) return false
    const live = originalChecks.value.find((constraint) => constraint.name === row.origin)
    if (!live) return false
    if (field === 'name') stageCheckWrites(rowId, [{ field, after: live.name }])
    else if (field === 'expression') stageCheckWrites(rowId, [{ field, after: live.expression }])
    else if (field === 'enforced') stageCheckWrites(rowId, [{ field, after: null }])
    else return false
    return true
  }

  // --- the triggers section's staging verbs ------------------------------

  /** One gesture's cell writes as one action; fields already carrying
   *  their value drop out (a no-op gesture costs no undo step). */
  function stageTriggerWrites(rowId: number, writes: Array<{ field: string; after: unknown }>): void {
    const row = triggerDraft.value.find((candidate) => candidate.id === rowId)
    if (!row) return
    const record = row as unknown as Record<string, unknown>
    const ops = writes
      .filter((write) => record[write.field] !== write.after)
      .map((write) => ({
        kind: 'cell' as const,
        row: { kind: 'identity' as const, rowId },
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) triggersLedger.append(ops)
  }

  /** Stage one trigger field. Name stages trimmed text; timing and
   *  event stage the canonical upper-case words (the cell shows the
   *  SQL word form, the server still validates); the body stages as
   *  typed — opaque text, trimmed at the payload. */
  function stageTriggerField(rowId: number, field: string, value: string): void {
    const row = triggerDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted) return
    if (field === 'name') {
      derivedTriggerNames.delete(rowId)
      stageTriggerWrites(rowId, [{ field, after: String(value).trim() }])
    } else if (field === 'timing' || field === 'event') {
      const staged = String(value).trim().toUpperCase()
      const writes: Array<{ field: string; after: unknown }> = [{ field, after: staged }]
      const derived = suggestTriggerName(
        field === 'timing' ? staged : row.timing,
        field === 'event' ? staged : row.event,
      )
      if (derivedTriggerNames.has(rowId) && derived !== '') writes.push({ field: 'name', after: derived })
      stageTriggerWrites(rowId, writes)
    } else if (field === 'body') {
      stageTriggerWrites(rowId, [{ field, after: String(value) }])
    }
  }

  function newTriggerRow(): StructureDraftTrigger {
    return {
      id: nextTriggerRowId.value++,
      origin: null,
      name: '',
      timing: '',
      event: '',
      body: '',
    }
  }

  /** The tail add — the new row appends; its name follows the staged
   *  timing and event until the name itself is edited. */
  function addTrigger(): StructureDraftTrigger {
    const row = triggersLedger.appendRow(newTriggerRow(), false)
    derivedTriggerNames.add(row.id)
    return row
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position; the reshape bumps the epoch. */
  function insertTriggerBefore(rowId: number): void {
    const index = triggerDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = triggersLedger.insertRowAt(newTriggerRow(), index, false)
    derivedTriggerNames.add(row.id)
  }

  /** One field's unstage — the staged value returns to the current
   *  trigger's. False when there is nothing to return to. */
  function unstageTriggerField(rowId: number, field: string): boolean {
    const row = triggerDraft.value.find((candidate) => candidate.id === rowId)
    if (!row || row.deleted || row.origin === null) return false
    const live = originalTriggers.value.find((trigger) => trigger.name === row.origin)
    if (!live) return false
    if (field === 'name') stageTriggerWrites(rowId, [{ field, after: live.name }])
    else if (field === 'timing') stageTriggerWrites(rowId, [{ field, after: live.timing }])
    else if (field === 'event') stageTriggerWrites(rowId, [{ field, after: live.event }])
    else if (field === 'body') stageTriggerWrites(rowId, [{ field, after: live.body }])
    else return false
    return true
  }

  // --- index-grid staging verbs -----------------------------------------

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
        row: { kind: 'identity' as const, rowId },
        field: write.field,
        after: write.after,
      }))
    if (ops.length > 0) indexLedger.append(ops)
  }

  /** Stage one index field. The fields mirror the wire: name/kind are
   *  text (kind is lowercased on stage — the wire's word form),
   *  unique toggles through null (first flip stages the current flag's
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
        const derived = suggestIndexName(String(value))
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
   *  survive (no epoch bump) and the selection moves to the row. */
  function addIndex(): StructureDraftIndex {
    const row = indexLedger.appendRow(newIndexRow())
    derivedIndexNames.add(row.id)
    return row
  }

  /** The insert-before add: the row is placed at the anchor's
   *  position; the reshape bumps the epoch. */
  function insertIndexBefore(rowId: number): void {
    const index = indexDraft.value.findIndex((candidate) => candidate.id === rowId)
    if (index < 0) return
    const row = indexLedger.insertRowAt(newIndexRow(), index)
    derivedIndexNames.add(row.id)
  }

  /** One field's unstage — the draft field returns to the current value
   *  (the three-state words map back to untouched; parts recomposes
   *  the current list). False when there is nothing to return to: a
   *  deleted or brand-new row, or an unknown field. */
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

  // --- the grid verbs' log-key dispatch ---------------------------------
  // The assembly and the verb bar address a ledger by its tab; the
  // log keys are the tabs' own names.

  type LedgerLogKey = 'draft' | 'index' | 'fk' | 'check' | 'trigger'

  function ledgerOf(
    log: LedgerLogKey,
  ): typeof fieldsLedger | typeof indexLedger | typeof fkLedger | typeof checksLedger | typeof triggersLedger {
    return log === 'draft'
      ? fieldsLedger
      : log === 'index'
        ? indexLedger
        : log === 'fk'
          ? fkLedger
          : log === 'check'
            ? checksLedger
            : triggersLedger
  }

  function runGesture<T>(log: LedgerLogKey, body: () => T): T {
    return ledgerOf(log).runGesture(body)
  }

  function beginGesture(log: LedgerLogKey): void {
    ledgerOf(log).beginGesture()
  }

  function endGesture(log: LedgerLogKey): void {
    ledgerOf(log).endGesture()
  }

  function undoFields(): void {
    fieldsLedger.undo()
  }

  function redoFields(): void {
    fieldsLedger.redoOne()
  }

  function undoIndexes(): void {
    indexLedger.undo()
  }

  function redoIndexes(): void {
    indexLedger.redoOne()
  }

  function undoForeignKeys(): void {
    fkLedger.undo()
  }

  function redoForeignKeys(): void {
    fkLedger.redoOne()
  }

  function undoChecks(): void {
    checksLedger.undo()
  }

  function redoChecks(): void {
    checksLedger.redoOne()
  }

  function undoTriggers(): void {
    triggersLedger.undo()
  }

  function redoTriggers(): void {
    triggersLedger.redoOne()
  }

  // --- the local diff (editing marks) ----------------------------------

  /** The payload and the diff both address the target shape — rows
   *  staged for delete leave it (as drops), their draft rows stay for
   *  the eye only. */
  const currentDraft = computed(() => draft.value.filter((row) => !row.deleted))
  const currentIndexDraft = computed(() => indexDraft.value.filter((row) => !row.deleted))

  const changes = computed(() =>
  diffStructure(original.value, currentDraft.value, currentPrimaryKey.value),
  )
  const indexChanges = computed(() =>
    diffIndexes(originalIndexes.value, currentIndexDraft.value),
  )
  const currentFkDraft = computed(() => fkDraft.value.filter((row) => !row.deleted))
  const fkChanges = computed(() =>
    diffForeignKeys(originalForeignKeys.value, currentFkDraft.value),
  )
  const currentCheckDraft = computed(() => checkDraft.value.filter((row) => !row.deleted))
  const checkChanges = computed(() =>
    diffChecks(originalChecks.value, currentCheckDraft.value),
  )
  const currentTriggerDraft = computed(() => triggerDraft.value.filter((row) => !row.deleted))
  const triggerChanges = computed(() =>
    diffTriggers(originalTriggers.value, currentTriggerDraft.value),
  )
  const tableCommentChanged = computed(() => tableComment.value !== originalTableComment.value)
  const dirtyCount = computed(
    () =>
      changes.value.length +
      indexChanges.value.length +
      fkChanges.value.length +
      checkChanges.value.length +
      triggerChanges.value.length +
      tableOptionChangedCount.value +
      (tableCommentChanged.value ? 1 : 0),
  )

  /** The intended primary key's member order: seeded by the current key's
   *  own order — the rows mirror the table's column order, which a
   *  key's member order need not follow, and seeding by row order
   *  would stage a DROP+ADD primary key on an untouched draft — then
   *  the ledger's primary writes replay in staging order — a claim
   *  moves the member to the tail, a release removes it. The checkbox
   *  marks alone cannot carry order; the order travels in the wire's
   *  primary_columns. */
  const primaryColumns = computed<string[]>(() => {
    const idByOrigin = new Map<string, number>()
    for (const row of fieldsLedger.base.value) {
      if (row.origin) idByOrigin.set(row.origin, row.id)
    }
    const order: number[] = []
    for (const name of currentPrimaryKey.value) {
      const id = idByOrigin.get(name)
      if (id !== undefined && !order.includes(id)) order.push(id)
    }
    // A current key member the seeding above did not place keeps its row
    // order — totality before order.
    for (const row of fieldsLedger.base.value) {
      if (row.primary && row.origin && !order.includes(row.id)) order.push(row.id)
    }
    for (const action of fieldsLedger.effectiveActions.value) {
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

  /** The current key projection per draft row — the Key column's read-only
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
    // Only drifted options travel: an untouched field's absence is the
    // wire's "carry the current value", immune to a catalog that lags.
    engine: tableOptionPayload('engine'),
    charset: tableOptionPayload('charset'),
    collation: tableOptionPayload('collation'),
    row_format: tableOptionPayload('rowFormat'),
    auto_increment: tableOptionPayload('autoIncrement'),
    primary_columns: primaryColumns.value,
    columns: currentDraft.value.map((row) => ({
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
    indexes: currentIndexDraft.value.map((row) => ({
      origin: row.origin ?? '',
      name: row.name,
      kind: row.kind,
      unique: row.unique ?? undefined,
      // Unparsable text goes out as a bare column name: the server's
      // index_column_missing shows it back in the plan — the cell's
      // text and the review never disagree silently.
      parts: parseIndexParts(row.partsText) ?? [{ column: row.partsText.trim() }],
      invisible: row.invisible === '' ? undefined : row.invisible,
      comment: row.comment ?? undefined,
    })),
    foreign_keys: currentFkDraft.value.map((row) => {
      // The reference text parses at the boundary; an unparsable text
      // keeps its raw shape so the plan's reference_invalid names it.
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
    checks: currentCheckDraft.value.map((row) => ({
      origin: row.origin ?? '',
      name: row.name,
      expression: row.expression.trim(),
      // The three-state pointer: absent = untouched (carry the current
      // flag); false must survive the omitted-key step.
      enforced: row.enforced ?? undefined,
    })),
    triggers: currentTriggerDraft.value.map((row) => ({
      origin: row.origin ?? '',
      name: row.name,
      timing: row.timing,
      event: row.event,
      body: row.body.trim(),
    })),
  }))

  // --- the server plan (the real statements) --------------------------

  const plan = ref<StructurePlan | null>(null)
  const planError = ref<RpcError | null>(null)
  const planning = ref(false)
  /** The confirm is an intent guard on removal gestures: a statement
   *  whose clauses drop a column, the primary key, or a foreign key or
   *  check constraint holds the apply behind one confirm — the one
   *  confirm a removal earns, understood without any SQL background.
   *  The wire's data_loss grade keeps its honest grading of silent
   *  rewrites (narrowings, charset moves) but drives no confirm: its
   *  warning reads as noise to the expert and as noise to the novice,
   *  and the SQL review surface carries the rest. */
  const planHasDrop = computed(
    () =>
      plan.value !== null &&
      plan.value.statements.some((statement) => statement.kind === 'drop'),
  )
  let planTimer: ReturnType<typeof setTimeout> | undefined
  let planSequence = 0
  /** The draft payload the current plan rendered from, captured at plan
   *  success. Apply replays exactly this payload, so the statements that
   *  run are the statements the review showed — a draft that moved
   *  after the review never reaches execution. */
  const planDraft = ref<StructureDraftInput | null>(null)

  async function requestPlan(): Promise<void> {
    if (snapshot.value === null) {
      // The snapshot read failed while the display reads stood: the
      // surface is browsable but not plannable — the refusal reads its
      // own words instead of silence.
      plan.value = null
      planDraft.value = null
      planError.value = new RpcError('structure.snapshot_missing')
      return
    }
    const payload = draftPayload.value
    const sequence = ++planSequence
    planning.value = true
    try {
      const result = await planStructure({
        connection_id: tab.connectionId,
        snapshot: snapshot.value,
        ...payload,
      })
      if (sequence !== planSequence) return // a newer draft superseded this answer
      plan.value = result
      planDraft.value = JSON.parse(JSON.stringify(payload)) as StructureDraftInput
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
  // SQL bar mid-gesture. Held, the bar keeps the pre-gesture plan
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
      planning.value = false // a click on the handle changed nothing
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

  watch([draft, indexDraft, fkDraft, checkDraft, triggerDraft, tableComment,
    tableEngine, tableCharset, tableCollation, tableRowFormat, tableAutoIncrement], () => {
    if (dirtyCount.value === 0) {
      plan.value = null
      planDraft.value = null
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

  /** Run the reviewed plan. A draft that moved after the review, or a
   *  missing base (no plan yet, a reload just replaced the snapshot),
   *  refuses with null — the refusal replans, the caller announces it
   *  with the structure.planStale notice, and nothing is sent. The
   *  server's hash check stays behind the refusal as the last
   *  invariant. Errors (cancellation, transport) propagate to the
   *  caller. */
  async function applyPlan(reviewed: StructurePlan): Promise<StructureApplyResult | null> {
    if (planDraft.value === null || snapshot.value === null) {
      void requestPlan()
      return null
    }
    if (JSON.stringify(draftPayload.value) !== JSON.stringify(planDraft.value)) {
      if (planTimer !== undefined) clearTimeout(planTimer)
      void requestPlan()
      return null
    }
    applying.value = true
    applyQueryId.value = uuid()
    try {
      return await applyStructure({
        connection_id: tab.connectionId,
        snapshot: snapshot.value,
        confirm_hash: reviewed.confirm_hash,
        query_id: applyQueryId.value,
        ...planDraft.value,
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
    snapshot,
    fieldsLedger,
    indexLedger,
    fkLedger,
    checksLedger,
    triggersLedger,
    draft,
    original,
    tableComment,
    originalTableComment,
    originalTableOptions,
    tableEngine,
    tableCharset,
    tableCollation,
    tableRowFormat,
    tableAutoIncrement,
    stageTableOption,
    indexDraft,
    originalIndexes,
    originalForeignKeys,
    fkDraft,
    originalChecks,
    checkDraft,
    originalTriggers,
    triggerDraft,
    selectedRowId: fieldsLedger.selectedRowId,
    selectedRow: fieldsLedger.selectedRow,
    stageField,
    stageTypeParams,
    stageIndexField,
    stageForeignKeyField,
    stageCheckField,
    stageTriggerField,
    addColumn,
    insertColumnBefore,
    addIndex,
    insertIndexBefore,
    stageIndexDelete: (rowId: number) => indexLedger.deleteRows([rowId]),
    stageIndexDeletes: (ids: number[]) => indexLedger.deleteRows(ids),
    unstageIndexDelete: (rowId: number) => indexLedger.restoreRows([rowId]),
    unstageIndexDeletes: (ids: number[]) => indexLedger.restoreRows(ids),
    unstageIndexField,
    addForeignKey,
    insertForeignKeyBefore,
    stageForeignKeyDelete: (rowId: number) => fkLedger.deleteRows([rowId]),
    stageForeignKeyDeletes: (ids: number[]) => fkLedger.deleteRows(ids),
    unstageForeignKeyDelete: (rowId: number) => fkLedger.restoreRows([rowId]),
    unstageForeignKeyDeletes: (ids: number[]) => fkLedger.restoreRows(ids),
    unstageForeignKeyField,
    addCheck,
    insertCheckBefore,
    stageCheckDelete: (rowId: number) => checksLedger.deleteRows([rowId]),
    stageCheckDeletes: (ids: number[]) => checksLedger.deleteRows(ids),
    unstageCheckDelete: (rowId: number) => checksLedger.restoreRows([rowId]),
    unstageCheckDeletes: (ids: number[]) => checksLedger.restoreRows(ids),
    unstageCheckField,
    addTrigger,
    insertTriggerBefore,
    stageTriggerDelete: (rowId: number) => triggersLedger.deleteRows([rowId]),
    stageTriggerDeletes: (ids: number[]) => triggersLedger.deleteRows(ids),
    unstageTriggerDelete: (rowId: number) => triggersLedger.restoreRows([rowId]),
    unstageTriggerDeletes: (ids: number[]) => triggersLedger.restoreRows(ids),
    unstageTriggerField,
    stageDelete: (rowId: number) => fieldsLedger.deleteRows([rowId]),
    stageDeletes: (ids: number[]) => fieldsLedger.deleteRows(ids),
    unstageDelete: (rowId: number) => fieldsLedger.restoreRows([rowId]),
    unstageDeletes: (ids: number[]) => fieldsLedger.restoreRows(ids),
    moveRow: (rowId: number, direction: -1 | 1) => fieldsLedger.moveRow(rowId, direction),
    moveRowTo: (rowId: number, target: number) => fieldsLedger.moveRowTo(rowId, target),
    unstageField,
    resetAll,
    changes,
    indexChanges,
    fkChanges,
    checkChanges,
    triggerChanges,
    dirtyCount,
    primaryColumns,
    changedFieldsByRow,
    keyMarkByRow,
    currentPrimaryKey,
    fieldsEpoch: fieldsLedger.epoch,
    indexEpoch: indexLedger.epoch,
    fkEpoch: fkLedger.epoch,
    checkEpoch: checksLedger.epoch,
    triggerEpoch: triggersLedger.epoch,
    runGesture,
    beginGesture,
    endGesture,
    undoFields,
    undoIndexes,
    undoForeignKeys,
    undoChecks,
    undoTriggers,
    redoFields,
    redoIndexes,
    redoForeignKeys,
    redoChecks,
    redoTriggers,
    canUndoFields: fieldsLedger.canUndo,
    canUndoIndexes: indexLedger.canUndo,
    canUndoForeignKeys: fkLedger.canUndo,
    canUndoChecks: checksLedger.canUndo,
    canUndoTriggers: triggersLedger.canUndo,
    canRedoFields: fieldsLedger.canRedo,
    canRedoIndexes: indexLedger.canRedo,
    canRedoForeignKeys: fkLedger.canRedo,
    canRedoChecks: checksLedger.canRedo,
    canRedoTriggers: triggersLedger.canRedo,
    plan,
    planError,
    planHasDrop,
    planning,
    holdPlan,
    releasePlan,
    applyPlan,
    applying,
    cancelApply,
  }
}
