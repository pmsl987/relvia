/** Insert-column helpers: the empty-text rule for the insert surfaces,
 *  one rule everywhere a cell can be staged. The metadata service
 *  judges the required flag (MySQL's auto-increment and
 *  generated-default escapes are dialect knowledge); this module
 *  only turns the facts into editor affordances. */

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
