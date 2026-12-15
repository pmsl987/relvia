/** Schema/table/column metadata API (mirror of the Go metadata service).
 *
 *  Column/FK results are memoized per session (desktop-tool convention:
 *  schema changes come from outside anyway — the connection reload
 *  clears the cache on demand). In-flight requests are shared, so hover
 *  prefetch and the actual open share one RPC.
 */

import { rpc } from '@/api/rpc'

export interface Schema {
  name: string
}

export interface TableMeta {
  schema: string
  name: string
  kind: 'table' | 'view'
  rows_est: number
}

/** One entry of the instance-wide name listing: a table or view by
 *  name, with its owning schema and kind. No statistics ride along. */
export interface TableName {
  schema: string
  name: string
  kind: 'table' | 'view'
}

/** The engine's built-in schemas: the tree renders them muted in
 *  place, the command palette keeps them out of its table entries. */
const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys'])

export function isSystemSchema(name: string): boolean {
  return SYSTEM_SCHEMAS.has(name)
}

export interface ColumnMeta {
  name: string
  type: string
  nullable: boolean
  is_primary: boolean
  comment: string
  /** Declared DEFAULT value/expression verbatim; absent = none (a
   *  nullable column then falls back to NULL, 5.7 spells an explicit
   *  DEFAULT NULL as the string "NULL"). */
  default?: string | null
  /** An INSERT omitting this column would fail (NOT NULL, no
   *  default, no auto-increment escape) — the driver judges, the
   *  bar flags it before the server rejects the apply. */
  insert_required?: boolean
  /** The server's column-level index projection: 'PRI' | 'UNI' |
   *  'MUL' | absent (none). Composite members beyond the leading
   *  column carry no mark. */
  column_key?: string
  /** The server's extra column verbatim ('auto_increment',
   *  'DEFAULT_GENERATED', 'VIRTUAL GENERATED', ...); the structure
   *  editor locks generated columns read-only off this marker. */
  extra?: string
  /** The column's character set in the wire's empty-when-absent shape
   *  (binary kinds, non-strings); a collation always follows its
   *  charset. */
  charset?: string
  collation?: string
}

export interface FK {
  name: string
  schema: string
  table: string
  column: string
  ref_schema: string
  ref_table: string
  ref_column: string
}

export interface IndexPartMeta {
  /** '' = a functional expression part. */
  column?: string
  /** The key-part length; 0 = the whole column. */
  prefix?: number
  desc?: boolean
  /** Verbatim server text; '' for a column part. */
  expression?: string
}

export interface IndexMeta {
  name: string
  columns: string[]
  unique: boolean
  kind: string
  cardinality?: number
  /** Each key part in key order (Parts[i] ↔ Columns[i] for a
   *  plain-column index). Invisible/Comment are 8.0+ display fields. */
  parts?: IndexPartMeta[]
  invisible?: boolean
  comment?: string
}

/** One named statistic as the server reports it (display name and raw
 *  value); empties are dropped server-side. */
export interface PropertyInfo {
  name: string
  value: string
}

export interface TableInfo {
  schema: string
  name: string
  kind: 'table' | 'view'
  properties: PropertyInfo[]
  indexes: IndexMeta[]
  /** The wire is the server's json tag verbatim (snake_case) — rpc
   *  renames nothing. */
  foreign_key_constraints?: ForeignKeyMeta[]
  check_constraints?: CheckMeta[]
  triggers?: TriggerMeta[]
}

/** One foreign key constraint of a table, the constraint-level
 *  aggregate: member columns in key order, the referenced table and
 *  columns, and the two actions in the server's own words. */
export interface ForeignKeyMeta {
  name: string
  columns: string[]
  ref_table: string
  ref_columns: string[]
  on_update: string
  on_delete: string
}

/** One check constraint of a table: the bare condition (the stored
 *  clause, the server's own spelling) and its enforced state. */
export interface CheckMeta {
  name: string
  expression: string
  enforced: boolean
}

/** One trigger of a table: the timing and event words in the server's
 *  own spelling and the body verbatim. */
export interface TriggerMeta {
  name: string
  timing: string
  event: string
  body: string
}

export function fetchSchemas(connectionId: string): Promise<Schema[]> {
  return rpc<Schema[]>('metadata.schemas', { connection_id: connectionId })
}

export function fetchTables(connectionId: string, schema: string): Promise<TableMeta[]> {
  return rpc<TableMeta[]>('metadata.tables', { connection_id: connectionId, schema })
}

/** The instance-wide name listing in one round trip — the tree's open
 *  gesture loads every schema's table list with it. */
export function fetchTableNames(connectionId: string): Promise<TableName[]> {
  return rpc<TableName[]>('metadata.table_names', { connection_id: connectionId })
}

/** Not memoized: storage stats drift, so every opening refetches. */
export function fetchTableInfo(
  connectionId: string,
  schema: string,
  table: string,
): Promise<TableInfo> {
  return rpc<TableInfo>('metadata.table_info', {
    connection_id: connectionId,
    schema,
    table,
  })
}

const columnsCache = new Map<string, Promise<ColumnMeta[]>>()
const foreignKeysCache = new Map<string, Promise<FK[]>>()

/** Drop all memoized metadata (the tree's connection reload). */
export function clearMetadataCache(): void {
  columnsCache.clear()
  foreignKeysCache.clear()
}

/** Drop one connection's memoized columns and foreign keys without
 *  disturbing other open connections. */
export function invalidateConnectionMetadata(connectionId: string): void {
  const prefix = `${connectionId}:`
  for (const key of columnsCache.keys()) {
    if (key.startsWith(prefix)) columnsCache.delete(key)
  }
  for (const key of foreignKeysCache.keys()) {
    if (key.startsWith(prefix)) foreignKeysCache.delete(key)
  }
}

/** Drop one table's memoized columns — the structure editor refetches
 *  after its applies changed the current shape. */
export function invalidateColumns(connectionId: string, schema: string, table: string): void {
  columnsCache.delete(`${connectionId}:${schema}.${table}`)
}

/** Drop one table's memoized foreign keys — the tree's table refresh
 *  invalidates it alongside the columns. */
export function invalidateForeignKeys(connectionId: string, schema: string, table: string): void {
  foreignKeysCache.delete(`${connectionId}:${schema}.${table}`)
}

export function fetchColumns(
  connectionId: string,
  schema: string,
  table: string,
): Promise<ColumnMeta[]> {
  const key = `${connectionId}:${schema}.${table}`
  let cached = columnsCache.get(key)
  if (!cached) {
    cached = rpc<ColumnMeta[]>('metadata.columns', {
      connection_id: connectionId,
      schema,
      table,
    }).catch((error: unknown) => {
      columnsCache.delete(key) // failures must not stick
      throw error
    })
    columnsCache.set(key, cached)
  }
  return cached
}

export function fetchForeignKeys(
  connectionId: string,
  schema: string,
  table: string,
): Promise<FK[]> {
  const key = `${connectionId}:${schema}.${table}`
  let cached = foreignKeysCache.get(key)
  if (!cached) {
    cached = rpc<FK[]>('metadata.foreign_keys', {
      connection_id: connectionId,
      schema,
      table,
    }).catch((error: unknown) => {
      foreignKeysCache.delete(key) // failures must not stick
      throw error
    })
    foreignKeysCache.set(key, cached)
  }
  return cached
}
