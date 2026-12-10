/**
 * Result-set export encoders (SPEC-export). The encoding rules are the
 * export contract shared with the Go-side export writer (spec-api
 * "Export encoding"): NULL and the empty string stay distinguishable in
 * both formats, and CSV cells neutralize spreadsheet formula prefixes.
 * Options tune the wizard path; defaults are the quick path's rules.
 */

export type ExportFormat = 'csv' | 'json'

/** A spreadsheet would execute these leading characters as a formula. */
const FORMULA_PREFIXES = new Set(['=', '+', '-', '@'])

/** A signed numeric literal cannot open a formula, and the guard's
 *  quote would turn the cell into text. Shared with the Go-side export
 *  writer — the export encoding contract. */
const NUMERIC_LITERAL = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/

/** The NULL literals of the export contract (EMPTY = empty field,
 *  indistinguishable from an empty string — the writer's choice). */
export type NullLiteral = '\\N' | 'NULL' | 'EMPTY'

export interface CsvOptions {
  delimiter?: string
  nullLiteral?: NullLiteral
  formulaGuard?: boolean
  bom?: boolean
  header?: boolean
}

export interface JsonOptions {
  indent?: boolean
}

function escapeForCharClass(text: string): string {
  return text.replace(/[\\\]^-]/g, '\\$&')
}

function csvField(value: unknown, delimiter: string, nullLiteral: string, formulaGuard: boolean): string {
  if (value === null || value === undefined) return nullLiteral
  let text = String(value)
  if (formulaGuard && text !== '' && FORMULA_PREFIXES.has(text[0]) && !NUMERIC_LITERAL.test(text)) {
    text = `'${text}`
  }
  if (new RegExp(`[${escapeForCharClass(delimiter)}"\r\n]`).test(text)) {
    text = `"${text.replaceAll('"', '""')}"`
  }
  return text
}

/** RFC 4180 with CRLF line endings and, by default, a UTF-8 BOM and a
 *  header line — Windows Excel opens the file directly. NULL → \N,
 *  empty string → empty field. */
export function toCsv(columns: string[], rows: unknown[][], options: CsvOptions = {}): string {
  const delimiter = options.delimiter ?? ','
  const nullText = options.nullLiteral === 'NULL' ? 'NULL' : options.nullLiteral === 'EMPTY' ? '' : '\\N'
  const formulaGuard = options.formulaGuard ?? true
  const field = (value: unknown): string =>
    csvField(value, delimiter, nullText, formulaGuard)
  const lines: string[] = []
  if (options.header ?? true) lines.push(columns.map(field).join(delimiter))
  for (const row of rows) lines.push(row.map(field).join(delimiter))
  if (lines.length === 0) return (options.bom ?? true) ? '\ufeff' : ''
  return ((options.bom ?? true) ? '\ufeff' : '') + lines.join('\r\n') + '\r\n'
}

function jsonRecord(columns: string[], row: unknown[], indent: boolean): string {
  // Manual assembly: Object keys would re-order numeric-looking column
  // names; the record must keep the result column order.
  if (indent) {
    const fields = columns.map(
      (name, index) => `    ${JSON.stringify(name)}: ${JSON.stringify(row[index] ?? null)}`,
    )
    return `{\n${fields.join(',\n')}\n  }`
  }
  const body = columns
    .map((name, index) => `${JSON.stringify(name)}:${JSON.stringify(row[index] ?? null)}`)
    .join(',')
  return `{${body}}`
}

/** A record array, one compact record per line by default; null keeps
 *  its JSON type and the empty string stays a string. */
export function toJsonRecords(columns: string[], rows: unknown[][], options: JsonOptions = {}): string {
  if (rows.length === 0) return '[]\n'
  const records = rows.map((row) => `  ${jsonRecord(columns, row, options.indent ?? false)}`)
  return `[\n${records.join(',\n')}\n]\n`
}

/** `{schema}_{table}_{yyyyMMdd_HHmmss}.{ext}` */
export function exportFileName(schema: string, table: string, format: ExportFormat): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${schema}_${table}_${stamp}.${format}`
}

/** Save in-memory text as a download (the loaded-scope export path). */
export function downloadTextFile(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url))
}

// ---- the shared preview sample rows ----
// Every preview-visible encoding case in six rows (NULL, empty string,
// formula prefixes, separator, quote, newline, negative number, a
// binary-ish payload column). The design studio's shape and the export
// window's demo preview encode the same rows through the same
// encoders, so they cannot drift.
export const EXPORT_SAMPLE_COLUMNS = ['id', 'name', 'note', 'amount', 'payload']
export const EXPORT_SAMPLE_ROWS: unknown[][] = [
  [1, 'alpha', null, -5, '00ff'],
  [2, '', 'a,b', 0, '10ce'],
  [3, '=SUM(A1)', 'he said "hi"', 19.99, '7f01'],
  [4, 'line1\nline2', null, null, 'dead'],
  [5, '+cmd', '@ref', 1500, 'beef'],
  [6, 'delta', 'plain', 42, '0a1b'],
]
