/**
 * Statement splitting for the SQL editor: `;` inside string literals,
 * escaped quotes, and comments never terminates a statement — the
 * editor's "run the statement at the cursor" depends on this being
 * exact.
 */

export interface StatementSpan {
  text: string
  start: number
  end: number
}

/** Split a script into trimmed statement spans. The last statement may
 *  be unterminated (no trailing `;`) — the editor still runs it. */
export function splitStatements(sql: string): StatementSpan[] {
  const spans: StatementSpan[] = []
  let start = 0
  let index = 0
  const push = (end: number): void => {
    const text = sql.slice(start, end).trim()
    if (text) spans.push({ text, start, end })
  }
  while (index < sql.length) {
    const char = sql[index]
    if (char === '\'' || char === '"' || char === '`') {
      index = skipQuoted(sql, index)
      continue
    }
    if (char === '-' && sql[index + 1] === '-' && opensLineComment(sql[index + 2])) {
      index = skipToLineEnd(sql, index)
      continue
    }
    if (char === '#') {
      index = skipToLineEnd(sql, index)
      continue
    }
    if (char === '/' && sql[index + 1] === '*') {
      index = skipBlockComment(sql, index)
      continue
    }
    if (char === ';') {
      push(index)
      index++
      start = index
      continue
    }
    index++
  }
  push(sql.length)
  return spans
}

/** The statement covering `cursor`, or null when the cursor sits in
 *  whitespace between statements. A non-empty selection takes
 *  precedence and is returned verbatim (the caller decides). */
export function statementAt(sql: string, cursor: number): string | null {
  const spans = splitStatements(sql)
  // A span's range is compared on the raw slice boundaries; a cursor
  // right after a `;` belongs to the next statement only once it has
  // content, so match on the trimmed span's own extent.
  for (const span of spans) {
    const from = startOfNonWhitespace(sql, span.start, span.end)
    if (from < 0) continue
    if (cursor >= from && cursor <= span.end) return span.text
  }
  return null
}

function startOfNonWhitespace(sql: string, from: number, end: number): number {
  for (let index = from; index < end; index++) {
    if (!/\s/.test(sql[index])) return index
  }
  return -1
}

function skipQuoted(sql: string, start: number): number {
  const quote = sql[start]
  let index = start + 1
  while (index < sql.length) {
    const char = sql[index]
    if (char === '\\' && quote !== '`') {
      index += 2 // backslash escape (MySQL default)
      continue
    }
    if (char === quote) {
      if (sql[index + 1] === quote) {
        index += 2 // doubled quote escape
        continue
      }
      return index + 1
    }
    index++
  }
  return index // unterminated literal: let the server complain
}

/** MySQL opens a `--` comment only when whitespace follows the dashes
 *  (end of input counts as end of line) — `1--2` is arithmetic. */
function opensLineComment(after: string | undefined): boolean {
  return after === undefined || /\s/.test(after)
}

function skipToLineEnd(sql: string, start: number): number {
  const newline = sql.indexOf('\n', start)
  return newline === -1 ? sql.length : newline + 1
}

function skipBlockComment(sql: string, start: number): number {
  const end = sql.indexOf('*/', start + 2)
  return end === -1 ? sql.length : end + 2
}
