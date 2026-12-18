/** Temporal-column helpers for grid editing: values follow MySQL's
 * literal formats (the wire passes them through verbatim), so the
 * helpers format local clock time into exactly what the server
 * parses. */

/** The expected-input hint for a temporal column's empty cell (the
 *  insert block's placeholder); '' on non-temporal columns. */
export function temporalHint(type: string): string {
  const kind = type.toUpperCase()
  if (kind === 'DATE') return 'YYYY-MM-DD'
  if (kind === 'DATETIME' || kind === 'TIMESTAMP') return 'YYYY-MM-DD HH:MM:SS'
  return ''
}
