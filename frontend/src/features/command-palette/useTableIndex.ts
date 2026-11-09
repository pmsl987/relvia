/**
 * Table index for the command palette's object entries: every table of
 * every connection, pulled once per session on first summon and cached
 * module-level — the Everything-style contract (full index, instant
 * client-side filtering). System schemas stay out; they are noise for
 * "quickly open a table".
 */
import { listConnections } from '@/features/connections/connection'
import { fetchSchemas, fetchTables } from '@/features/schema-tree/schemaTree'

export interface TableRef {
  connectionId: string
  connectionName: string
  schema: string
  table: string
}

const SYSTEM_SCHEMAS = new Set([
  'information_schema',
  'mysql',
  'performance_schema',
  'sys',
])

let cache: TableRef[] | null = null

export async function ensureTableIndex(): Promise<TableRef[]> {
  if (cache) return cache
  const connections = await listConnections().catch(() => [])
  const perConnection = await Promise.all(
    connections.map(async (connection) => {
      const schemas = await fetchSchemas(connection.id).catch(() => [])
      const relevant = schemas.filter((schema) => !SYSTEM_SCHEMAS.has(schema.name))
      const perSchema = await Promise.all(
        relevant.map(async (schema) => {
          const tables = await fetchTables(connection.id, schema.name).catch(() => [])
          return tables.map(
            (table): TableRef => ({
              connectionId: connection.id,
              connectionName: connection.name,
              schema: schema.name,
              table: table.name,
            }),
          )
        }),
      )
      return perSchema.flat()
    }),
  )
  cache = perConnection
    .flat()
    .sort((a, b) => `${a.schema}.${a.table}`.localeCompare(`${b.schema}.${b.table}`))
  return cache
}
