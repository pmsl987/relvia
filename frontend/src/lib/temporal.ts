/** Temporal-column helpers for grid editing: values ride MySQL's
 * literal formats (the wire passes them through verbatim), so the
 * helpers format local clock time into exactly what the server
 * parses. */

/** A typed default for a new row's temporal column: DATE gets the
 *  local day, DATETIME/TIMESTAMP the local second. TIME and YEAR have
 *  no sensible default (ambiguous beats wrong) — null means "leave
 *  the cell untouched". */
export function temporalDefault(type: string, now = new Date()): string | null {
  const kind = type.toUpperCase()
  if (kind !== 'DATE' && kind !== 'DATETIME' && kind !== 'TIMESTAMP') return null
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  if (kind === 'DATE') return date
  return `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

/** The expected-input hint for a temporal column's empty cell (the
 *  band's placeholder); '' on non-temporal columns. */
export function temporalHint(type: string): string {
  const kind = type.toUpperCase()
  if (kind === 'DATE') return 'YYYY-MM-DD'
  if (kind === 'DATETIME' || kind === 'TIMESTAMP') return 'YYYY-MM-DD HH:MM:SS'
  return ''
}
