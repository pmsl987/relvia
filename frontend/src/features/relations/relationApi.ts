/** Real RPC API for relation management + metadata loading.
 *  Replaces the mock layer; view swaps one import.
 */
import { rpc } from '@/api/rpc'
import type { MetaTable, Relation } from './relationTypes'

// ---- Relation CRUD ----

export function listRelations(connectionId: string): Promise<Relation[]> {
  return rpc<Relation[]>('relation.list', { connection_id: connectionId })
}

export function saveRelation(relation: Relation): Promise<Relation> {
  return rpc<Relation>('relation.save', relation)
}

export function deleteRelation(id: string): Promise<unknown> {
  return rpc('relation.delete', { id })
}

// ---- ER canvas layout (get/put combined) ----

interface LayoutResponse {
  positions: string
}

/** Load saved card positions; returns null when no layout saved. */
export async function loadLayout(
  connectionId: string,
  schema: string,
): Promise<Record<string, { x: number; y: number }> | null> {
  const response = await rpc<LayoutResponse>('relation.layout', {
    connection_id: connectionId,
    schema,
  })
  if (!response.positions || response.positions === '{}') return null
  try {
    return JSON.parse(response.positions)
  } catch {
    return null
  }
}

/** Save card positions (debounced by the caller). */
export function saveLayout(
  connectionId: string,
  schema: string,
  positions: Record<string, { x: number; y: number }>,
): Promise<unknown> {
  return rpc('relation.layout', {
    connection_id: connectionId,
    schema,
    positions: JSON.stringify(positions),
  })
}

// ---- Metadata loading (schemas, tables, columns) ----

interface SchemaName {
  name: string
}

interface TableMetaWire {
  schema: string
  name: string
  kind: 'table' | 'view'
  rows_est: number
}

interface ColumnWire {
  name: string
  type: string
  nullable: boolean
  is_primary: boolean
}

/** System schemas sorted last. */
const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys'])

export async function loadSchemas(connectionId: string): Promise<string[]> {
  const schemas = await rpc<SchemaName[]>('metadata.schemas', { connection_id: connectionId })
  return schemas
    .map((schema) => schema.name)
    .filter((name) => !SYSTEM_SCHEMAS.has(name))
    .sort()
}

export async function loadTables(connectionId: string, schema: string): Promise<string[]> {
  const tables = await rpc<TableMetaWire[]>('metadata.tables', {
    connection_id: connectionId,
    schema,
  })
  return tables.map((table) => table.name)
}

export async function loadColumns(
  connectionId: string,
  schema: string,
  table: string,
): Promise<MetaTable['columns']> {
  const columns = await rpc<ColumnWire[]>('metadata.columns', {
    connection_id: connectionId,
    schema,
    table,
  })
  return columns.map((column) => ({
    name: column.name,
    is_primary: column.is_primary,
  }))
}

/** Load tables with columns for a schema (batch, for the ER canvas). */
export async function loadTablesWithColumns(
  connectionId: string,
  schema: string,
): Promise<MetaTable[]> {
  const tableNames = await loadTables(connectionId, schema)
  const tables = await Promise.all(
    tableNames.map(async (name): Promise<MetaTable> => ({
      schema,
      name,
      columns: await loadColumns(connectionId, schema, name),
    })),
  )
  return tables
}
