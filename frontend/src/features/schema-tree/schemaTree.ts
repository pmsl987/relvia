/** Typed metadata API and tree model helpers. */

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

export function fetchColumns(
  connectionId: string,
  schema: string,
  table: string,
): Promise<ColumnMeta[]> {
  return rpc<ColumnMeta[]>('metadata.columns', {
    connection_id: connectionId,
    schema,
    table,
  })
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
  return rpc<FK[]>('metadata.foreign_keys', {
    connection_id: connectionId,
    schema,
    table,
  })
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
