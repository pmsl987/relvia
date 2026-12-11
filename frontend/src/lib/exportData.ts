/**
 * Result-set export encoders (SPEC-export). The encoding rules are the
 * export contract shared with the Go-side export writer (spec-api
 * "Export encoding"): NULL and the empty string stay distinguishable in
 * both formats, and CSV cells neutralize spreadsheet formula prefixes.
 * Options tune the wizard path; defaults are the quick path's rules.
 */

export type ExportFormat = 'csv' | 'json' | 'xlsx' | 'sql'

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
  /** The file's byte-level encoding (the Go writer's layer; this
   *  character-level encoder is unchanged by it). */
  encoding?: 'utf-8' | 'gbk'
}

export interface JsonOptions {
  indent?: boolean
  /** All-ASCII output: string text becomes \uXXXX escapes. */
  escapeNonAscii?: boolean
}

/** The xlsx cell typing: numeric (the default) writes plain integers
 *  and float/double as number cells, text writes every value as
 *  literal text. NULL is an empty cell and binary columns are the
 *  length placeholder in both modes. */
export interface XlsxOptions {
  cellType?: 'numeric' | 'text'
}

/** The sql writer options: the INSERT semantics, the rows per
 *  statement, and whether the file opens with the table's CREATE
 *  statement. */
export interface SqlOptions {
  insertVerb?: 'insert' | 'insert_ignore' | 'replace'
  batchRows?: number
  ddl?: boolean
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

/** All-ASCII rewrite of a marshalled JSON fragment: every rune past
 *  ASCII becomes its \uXXXX escape (a surrogate pair past the BMP).
 *  Flat is safe — the fragment's only non-ASCII content is string
 *  text. Shared with the Go-side export writer — the export contract. */
function asciiEscape(fragment: string): string {
  if (!/[^\x00-\x7F]/.test(fragment)) return fragment
  return fragment.replace(/[^\x00-\x7F]/gu, (char) => {
    const point = char.codePointAt(0)!
    if (point > 0xffff) {
      const offset = point - 0x10000
      return `\\u${hex4(0xd800 + (offset >>> 10))}\\u${hex4(0xdc00 + (offset & 0x3ff))}`
    }
    return `\\u${hex4(point)}`
  })
}

function hex4(value: number): string {
  return value.toString(16).padStart(4, '0')
}

/** The json record shapes: compact is NDJSON — one complete record
 *  per line, no wrapper, no separators; indented is the record array.
 *  null keeps its JSON type and the empty string stays a string. */
export function toJsonRecords(columns: string[], rows: unknown[][], options: JsonOptions = {}): string {
  const indent = options.indent ?? false
  if (rows.length === 0) return indent ? '[]\n' : ''
  const records = rows.map((row) => {
    const record = jsonRecord(columns, row, indent)
    const text = options.escapeNonAscii ? asciiEscape(record) : record
    return indent ? `  ${text}` : text
  })
  if (indent) return `[\n${records.join(',\n')}\n]\n`
  return `${records.join('\n')}\n`
}

/** `{schema}_{table}.{ext}` — no timestamp: a collision numbers
 *  beside the taken name (spec-api §8), visible instead of hidden in
 *  a fresh stamp. */
export function exportFileName(schema: string, table: string, format: ExportFormat): string {
  return `${schema}_${table}.${format}`
}
