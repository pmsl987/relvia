/** Table-structure edit API (mirror of the Go structure service).
 *
 *  The client never assembles DDL: it loads a snapshot of the table's
 *  whole state, sends the snapshot with every draft, and the server
 *  renders the statements against that snapshot — the table the user
 *  saw, never a fresh read. Plan is the review channel (the preview
 *  mirrors it while editing, the review document reviews it at apply
 *  time); apply replans, verifies the confirmation hash, and runs the
 *  statements in order. */

import { rpc } from '@/api/rpc'

/** One consequence tier per statement: metadata-only work, a table
 *  rebuild, or a change that can lose data. */
export type StructureTier = 'instant' | 'rebuild' | 'data_loss'

/** One column of a structure draft (the wire's six attributes plus
 *  the origin marker). */
export interface StructureColumnInput {
  /** The live column name this row edits; '' = a new column; a rename
   *  is name differing from a non-empty origin. */
  origin: string
  name: string
  type: string
  nullable: boolean
  /** Three-state: absent = no clause; 'NULL' = DEFAULT NULL (the same
   *  clause as absent on a nullable column); '' = DEFAULT ''. */
  default?: string | null
  comment: string
  /** The row is a member of the draft's primary key; the marked rows
   *  in draft order are the intended key. */
  primary?: boolean
  /** Three-state: absent = untouched (carry the live attribute); 'on'
   *  stages it, 'off' stages it off (integer families only — the
   *  server refuses the rest, and the key-membership rule comes with
   *  it). */
  auto_increment?: 'on' | 'off'
  /** '' = untouched; otherwise the ON UPDATE expression verbatim
   *  (timestamp/datetime families only). */
  on_update?: string
  /** Both empty = untouched (carry the live pair, or none on a
   *  non-character type); a collation always follows its charset. */
  charset?: string
  collation?: string
  /** Three-state, same words as auto_increment. */
  invisible?: 'on' | 'off'
}

/** One key part of a draft index row: a column reference (column
 *  non-empty, optional prefix length and direction) or a functional
 *  expression (verbatim server text). */
export interface StructureIndexPartInput {
  column?: string
  /** The key-part length; 0 = the whole column. */
  prefix?: number
  desc?: boolean
  expression?: string
}

/** One row of the draft's index grid, secondary indexes only: PRIMARY
 *  is the columns grid's key marks, never a row here. */
export interface StructureIndexInput {
  /** The live index name this row edits; '' = a new index; a rename
   *  is name differing from a non-empty origin. */
  origin: string
  name: string
  /** Three-state: absent = untouched (carry the live kind);
   *  'btree'/'hash'/'fulltext'/'spatial' staged. */
  kind?: string
  /** Pointer because both values are real edits: absent = untouched
   *  (carry the live flag); a flip is a definition change. */
  unique?: boolean
  parts?: StructureIndexPartInput[]
  /** Three-state, same words as the column's invisible. */
  invisible?: 'on' | 'off'
  /** Pointer: absent = untouched, present = the staged value (''
   *  clears it). */
  comment?: string
}

export interface StructureDraftInput {
  table_comment?: string
  /** The table options: always-sent strings on this client (the server
   *  skips a value equal to the live one); on the wire each is a
   *  three-state pointer whose absence means untouched. The counter
   *  rides a string — BIGINT UNSIGNED sits past JSON number precision. */
  engine?: string
  charset?: string
  collation?: string
  row_format?: string
  auto_increment?: string
  columns: StructureColumnInput[]
  /** The intended primary key's member order (final names); the
   *  server renders the key in this order when it carries every
   *  primary-marked column, falling back to the columns' draft
   *  order otherwise. */
  primary_columns?: string[]
  /** Additive; absent = no index edits. Indexes the draft never
   *  claims are dropped — whole-grid semantics, guarded by the review
   *  document. */
  indexes?: StructureIndexInput[]
  /** Additive in the same shape: absent = no foreign key edits; a
   *  constraint the draft never claims is dropped. */
  foreign_keys?: StructureForeignKeyInput[]
  /** Additive in the same shape: absent = no check edits; a constraint
   *  the draft never claims is dropped. */
  checks?: StructureCheckInput[]
  /** Additive in the same shape: absent = no trigger edits; a trigger
   *  the draft never claims is dropped. Trigger edits render standalone
   *  DROP / CREATE statements after the ALTER, not ALTER clauses. */
  triggers?: StructureTriggerInput[]
}

/** One row of the draft's foreign keys section, the constraint-level
 *  aggregate. MySQL has no ALTER FOREIGN KEY — the server renders any
 *  change as a DROP+ADD pair; the actions carry '' (carry live) or the
 *  staged word. */
export interface StructureForeignKeyInput {
  origin: string
  name: string
  columns: string[]
  ref_table: string
  ref_columns: string[]
  on_update?: string
  on_delete?: string
}

/** One row of the draft's checks section: the bare condition plus the
 *  enforced flag. MySQL has no rename or in-place rewrite — the server
 *  renders any definition change as a DROP+ADD pair; only the isolated
 *  enforced flip renders ALTER CHECK. */
export interface StructureCheckInput {
  /** The live constraint name this row edits; '' = a new check; a
   *  rename is name differing from a non-empty origin. */
  origin: string
  name: string
  /** The bare condition verbatim; the server wraps it in parentheses. */
  expression: string
  /** Pointer because both values are real edits: absent = untouched
   *  (carry the live flag). */
  enforced?: boolean
}

/** One row of the draft's triggers section. MySQL has no ALTER or
 *  RENAME TRIGGER — the server renders any change as a standalone
 *  DROP+CREATE pair, pinning the recreated trigger back into its
 *  original execution slot with PRECEDES. */
export interface StructureTriggerInput {
  /** The live trigger name this row edits; '' = a new trigger; a
   *  rename is name differing from a non-empty origin. */
  origin: string
  name: string
  /** BEFORE / AFTER; the server renders the canonical upper-case word
   *  whatever the spelling, and refuses anything else. */
  timing: string
  /** INSERT / UPDATE / DELETE; same canonical-word rule. */
  event: string
  /** The trigger body verbatim — opaque text, no column gate. */
  body: string
}

export interface StructureStatement {
  kind: 'add' | 'drop' | 'modify' | 'rename'
  /** Display name: the draft column's name, or the table on the
   *  table-comment statement. */
  column: string
  sql: string
  tier: StructureTier
}

export interface StructurePlan {
  statements: StructureStatement[]
  worst_tier: StructureTier
  confirm_hash: string
}

/** The table state one load saw — the base every plan and apply diffs
 *  against. Held verbatim and sent back with each draft, so a change
 *  another session made in between can never enter a plan: it is not in
 *  the snapshot, so the whole-grid drop cannot reach it. The
 *  auto-increment counter is absent on purpose — it moves with every
 *  insert; a staged counter renders from the draft alone. */
export interface StructureSnapshotColumn {
  name: string
  type: string
  nullable: boolean
  comment: string
  /** Absent = no default clause. */
  default?: string
  extra: string
  /** '' serializes as absent: the empty string and the catalog's NULL
   *  are one state on the wire. */
  charset?: string
  collation?: string
  generation_expression?: string
  /** 0 = none. */
  srid?: number
}

export interface StructureSnapshotIndexPart {
  /** '' for a functional part. */
  column?: string
  /** Absent = the whole column. */
  prefix?: number
  desc?: boolean
  /** '' for a column part. */
  expression?: string
}

export interface StructureSnapshotIndex {
  name: string
  primary: boolean
  unique: boolean
  kind: string
  parts: StructureSnapshotIndexPart[]
  invisible: boolean
  comment: string
}

export interface StructureSnapshotTrigger {
  name: string
  timing: string
  event: string
  body: string
  /** The trigger's slot in its execution-order group (ACTION_ORDER) —
   *  planning input the display meta never carries. */
  order: number
}

export interface StructureSnapshot {
  schema: string
  table: string
  options: {
    engine: string
    charset: string
    collation: string
    row_format: string
    comment: string
  }
  primary_key: string[]
  columns: StructureSnapshotColumn[]
  indexes: StructureSnapshotIndex[]
  foreign_keys: { name: string; columns: string[]; ref_table: string; ref_columns: string[]; on_update: string; on_delete: string }[]
  checks: { name: string; expression: string; enforced: boolean }[]
  triggers: StructureSnapshotTrigger[]
}

export interface ReadParams {
  connection_id: string
  schema: string
  table: string
}

/** Read the table's whole current state as the snapshot the page holds
 *  and sends back with every plan and apply. */
export function readStructure(params: ReadParams): Promise<StructureSnapshot> {
  return rpc<StructureSnapshot>('structure.read', params)
}

export interface PlanParams extends StructureDraftInput {
  connection_id: string
  /** The diff base — the snapshot the page loaded. Carries the table's
   *  identity (schema and table). */
  snapshot: StructureSnapshot
}

/** Plan a draft: render its statements against the page's snapshot. Pure
 *  review — nothing executes. */
export function planStructure(params: PlanParams): Promise<StructurePlan> {
  return rpc<StructurePlan>('structure.plan', params)
}

/** One statement's outcome. A failed statement carries the same coded
 *  error shape the edit channel's apply failures use. */
export interface StructureStatementStatus {
  index: number
  status: 'applied' | 'failed' | 'skipped'
  error?: { code: string; params?: Record<string, unknown>; detail?: string }
}

export interface StructureApplyResult {
  statuses: StructureStatementStatus[]
  applied: number
}

export interface ApplyParams extends StructureDraftInput {
  connection_id: string
  /** The same snapshot the reviewed plan came from. */
  snapshot: StructureSnapshot
  confirm_hash: string
  query_id?: string
}

/** Apply a reviewed plan: the server replans the draft against the same
 *  snapshot, refuses a hash that no longer matches (the draft changed
 *  after the review — the client's fingerprint check makes that
 *  unreachable in practice, the check stays as the invariant's guard),
 *  then executes the statements in order, stopping at the first
 *  failure. No client timeout: the run is user-cancellable (query.cancel)
 *  and the server keeps it alive past a disconnect — a timer here would
 *  orphan the still-running result. Execution outcomes arrive as data —
 *  DDL commits implicitly, there is no rollback to report, only how far
 *  the run reached. */
export function applyStructure(params: ApplyParams): Promise<StructureApplyResult> {
  return rpc<StructureApplyResult>('structure.apply', params, { timeoutMs: null })
}
