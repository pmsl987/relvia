/** Tree-model helpers over the metadata types: system-schema handling,
 *  the display sort order, and the search hit track. The fetchers
 *  themselves live in @/api/metadata. */

import type { Schema, TableMeta } from '@/api/metadata'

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

/** One rendered schema of the filtered tree: the schema row (a name
 *  match, or the path to matching tables) and the tables that render
 *  under it — only the tables whose own name matches. */
export interface SearchFilterEntry {
  schema: Schema
  tables: TableMeta[]
}

/** The filtered tree over the loaded names: per connection, only the
 *  schemas that match or carry matching tables, and under each only
 *  the matching tables — a schema-level hit never pulls its whole
 *  table list (typing a common letter must not force-render tens of
 *  thousands of rows). An unopened connection contributes nothing (no
 *  data loaded), which is what makes the search's scope read true: a
 *  miss within opened connections is a miss on the server. */
export function buildSearchFilter(
  connections: { id: string }[],
  schemasByConnection: Record<string, Schema[]>,
  tablesBySchema: Record<string, TableMeta[]>,
  pattern: RegExp,
): Map<string, SearchFilterEntry[]> {
  const byConnection = new Map<string, SearchFilterEntry[]>()
  for (const connection of connections) {
    const entries: SearchFilterEntry[] = []
    for (const schema of schemasByConnection[connection.id] ?? []) {
      const tables = (tablesBySchema[`${connection.id}:${schema.name}`] ?? []).filter((table) =>
        pattern.test(table.name),
      )
      if (pattern.test(schema.name) || tables.length > 0) {
        entries.push({ schema, tables })
      }
    }
    if (entries.length > 0) byConnection.set(connection.id, entries)
  }
  return byConnection
}
