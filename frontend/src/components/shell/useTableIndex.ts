/**
 * Table index for the command palette's object entries: every table of
 * every connection, pulled once per session on first open and cached
 * module-level — the Everything-style contract (full index, instant
 * client-side filtering). System schemas stay out; they are noise for
 * "quickly open a table".
 */
import { listConnections } from '@/api/connection'
import { fetchTableNames } from '@/api/metadata'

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
      const names = await fetchTableNames(connection.id).catch(() => [])
      return names
        .filter((entry) => !SYSTEM_SCHEMAS.has(entry.schema))
        .map(
          (entry): TableRef => ({
            connectionId: connection.id,
            connectionName: connection.name,
            schema: entry.schema,
            table: entry.name,
          }),
        )
    }),
  )
  cache = perConnection
    .flat()
    .sort((a, b) => `${a.schema}.${a.table}`.localeCompare(`${b.schema}.${b.table}`))
  return cache
}
