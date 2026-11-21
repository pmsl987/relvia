/** Insert-column helpers: what a fresh row starts from. The metadata
 *  service judges the required flag (MySQL's auto-increment and
 *  generated-default escapes are dialect knowledge); this module
 *  only turns the facts into editor affordances. */

import { temporalDefault } from '@/lib/temporal'

/** The subset of ColumnMeta the seed rules reason about (structural,
 *  so a query-result column works too — metadata may have failed to
 *  load). */
export interface InsertColumnConstraints {
  nullable?: boolean
  default?: string | null
  insert_required?: boolean
}

/** The seed cells a fresh insert row starts from: temporal columns
 *  with no declared default get the local now (editing a default
 *  beats inventing a format; clearing reverts to leaving the column
 *  out, the server default applies). A declared default speaks for
 *  itself — prefilling over it would hide the omission the user
 *  probably wanted. */
export function insertSeed(
  columns: Array<InsertColumnConstraints & { name: string; type: string }>,
  now = new Date(),
): Array<{ column: string; value: unknown }> {
  const seed: Array<{ column: string; value: unknown }> = []
  for (const column of columns) {
    if (column.default != null) continue
    const value = temporalDefault(column.type, now)
    if (value !== null) seed.push({ column: column.name, value })
  }
  return seed
}
