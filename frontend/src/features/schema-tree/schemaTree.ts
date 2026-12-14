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

/** One search hit: a schema, or a table inside its schema. */
export interface SearchHit {
  connectionId: string
  schema: string
  /** Absent on a schema-level hit. */
  table?: string
}

/** The query's hit track: every schema and table name match across the
 *  opened connections, collapsed branches included — the opened
 *  connection's whole name list is searchable wherever it sits in the
 *  tree. An unopened connection contributes nothing (no data loaded),
 *  which is what makes the search's scope read true: a miss within
 *  opened connections is a miss on the server. */
export function searchHits(
  connections: { id: string }[],
  schemasByConnection: Record<string, Schema[]>,
  tablesBySchema: Record<string, TableMeta[]>,
  pattern: RegExp,
): SearchHit[] {
  const hits: SearchHit[] = []
  for (const connection of connections) {
    for (const schema of schemasByConnection[connection.id] ?? []) {
      if (pattern.test(schema.name)) {
        hits.push({ connectionId: connection.id, schema: schema.name })
      }
      for (const table of tablesBySchema[`${connection.id}:${schema.name}`] ?? []) {
        if (pattern.test(table.name)) {
          hits.push({ connectionId: connection.id, schema: schema.name, table: table.name })
        }
      }
    }
  }
  return hits
}
