/** Tree-model helpers over the metadata types: system-schema handling,
 *  the display sort order, the search hit track, and the virtual
 *  window's scroll geometry. The fetchers themselves live in
 *  @/api/metadata. */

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

// --- virtual window geometry ---
// Tree rows are uniform and rem-based, so the window math is plain
// arithmetic on a caller-supplied row height — no measurement, no
// library. Row i occupies [i × rowHeight, (i+1) × rowHeight) counted
// from the first row; a caller whose scroll container insets its
// content (the tree's p-1) subtracts that inset before calling and
// adds it back when assigning scrollTop.

/** Rows rendered beyond the visible window on each side — the buffer
 *  that keeps fast scrolling from exposing bare spacer. */
export const TREE_OVERSCAN = 8

export type ScrollMode = 'nearest' | 'center'

/** The row-index window covering the viewport, padded by `overscan`
 *  rows on each side. `end` is exclusive — pairs with slice. A
 *  viewport wider than the content (or empty input) yields an empty
 *  window: the math stays honest, mount-order races are the caller's
 *  to smooth over. */
export function visibleRowRange(
  scrollTop: number,
  viewportHeight: number,
  rowCount: number,
  rowHeight: number,
  overscan: number,
): { start: number; end: number } {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const end = Math.min(rowCount, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan)
  return { start: Math.min(start, end), end }
}

/** The scrollTop that brings row `index` into view. `nearest` leaves a
 *  fully visible row where it sits and pulls a straddling row just
 *  inside the nearer edge; `center` puts the row's middle at the
 *  viewport's middle. Clamped at the top edge; the browser clamps the
 *  bottom against the content. */
export function scrollForIndex(
  index: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  mode: ScrollMode,
): number {
  if (mode === 'center') {
    return Math.max(0, index * rowHeight + rowHeight / 2 - viewportHeight / 2)
  }
  const top = index * rowHeight
  if (top < scrollTop) return top
  if (top + rowHeight > scrollTop + viewportHeight) return top + rowHeight - viewportHeight
  return scrollTop
}
