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
  /** The server's extra markers verbatim ("VIRTUAL GENERATED",
   *  "auto_increment", …). */
  extra?: string
}

/** The seed cells a fresh insert row starts from: temporal columns
 *  with no declared default get the local now (editing a default
 *  beats inventing a format; clearing reverts to leaving the column
 *  out, the server default applies). A declared default speaks for
 *  itself — prefilling over it would hide the omission the user
 *  probably wanted. Generated columns are never seeded: the server
 *  computes them and rejects an assigned value. */
export function insertSeed(
  columns: Array<InsertColumnConstraints & { name: string; type: string }>,
  now = new Date(),
): Array<{ column: string; value: unknown }> {
  const seed: Array<{ column: string; value: unknown }> = []
  for (const column of columns) {
    if (column.default != null) continue
    if (column.extra?.includes('GENERATED')) continue
    const value = temporalDefault(column.type, now)
    if (value !== null) seed.push({ column: column.name, value })
  }
  return seed
}

/** The staging verbs stageInsertText needs — the useTableEdit composable
 *  satisfies this structurally, keeping the rule testable without it. */
export interface InsertCellStaging {
  stageInsertCell(id: string, column: string, value: unknown): void
  unstageInsertCell(id: string, column: string): void
}

/** The insert surfaces' empty-text rule (one rule everywhere a cell can
 *  be staged): a cleared string column stages a real '' (the NOT NULL
 *  DEFAULT '' table convention), a cleared anything-else returns the
 *  cell to untouched — the server default then applies. */
export function stageInsertText(
  staging: InsertCellStaging,
  columns: Array<{ name: string; type: string }>,
  id: string,
  column: string,
  text: string,
): void {
  if (text !== '') {
    staging.stageInsertCell(id, column, text)
    return
  }
  const type = columns.find((candidate) => candidate.name === column)?.type ?? ''
  const upper = type.toUpperCase()
  if (upper.includes('CHAR') || upper.includes('TEXT')) staging.stageInsertCell(id, column, '')
  else staging.unstageInsertCell(id, column)
}
