/** Typed metadata API and tree model helpers.
 *
 *  Column/FK results are memoized per session (desktop-tool convention:
 *  schema changes come from outside anyway — the connection reload
 *  clears the cache on demand). In-flight requests are shared, so hover
 *  prefetch and the actual open land on one RPC.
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

export interface ColumnMeta {
  name: string
  type: string
  nullable: boolean
  is_primary: boolean
}

export function fetchSchemas(connectionId: string): Promise<Schema[]> {
  return rpc<Schema[]>('metadata.schemas', { connection_id: connectionId })
}

export function fetchTables(connectionId: string, schema: string): Promise<TableMeta[]> {
  return rpc<TableMeta[]>('metadata.tables', { connection_id: connectionId, schema })
}

const columnsCache = new Map<string, Promise<ColumnMeta[]>>()
const foreignKeysCache = new Map<string, Promise<FK[]>>()

/** Drop all memoized metadata (the tree's connection reload). */
export function clearMetadataCache(): void {
  columnsCache.clear()
  foreignKeysCache.clear()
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

export interface FK {
  name: string
  schema: string
  table: string
  column: string
  ref_schema: string
  ref_table: string
  ref_column: string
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

/** System schemas sort last and render muted. */
const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys'])

export function isSystemSchema(name: string): boolean {
  return SYSTEM_SCHEMAS.has(name)
}

/** Sort schemas: user schemas first alphabetically, system schemas last. */
export function sortSchemas(schemas: Schema[]): Schema[] {
  return [...schemas].sort((a, b) => {
    const systemA = isSystemSchema(a.name) ? 1 : 0
    const systemB = isSystemSchema(b.name) ? 1 : 0
    if (systemA !== systemB) return systemA - systemB
    return a.name.localeCompare(b.name)
  })
}
