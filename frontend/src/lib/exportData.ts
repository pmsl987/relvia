/**
 * Result-set export encoders (SPEC-export). The encoding rules are the
 * export contract shared with the Go-side export writer (spec-api
 * "Export encoding"): NULL and the empty string stay distinguishable in
 * both formats, and CSV cells neutralize spreadsheet formula prefixes.
 */

export type ExportFormat = 'csv' | 'json'

/** A spreadsheet would execute these leading characters as a formula. */
const FORMULA_PREFIXES = new Set(['=', '+', '-', '@'])

function csvField(value: unknown): string {
  if (value === null || value === undefined) return '\\N'
  let text = String(value)
  if (text !== '' && FORMULA_PREFIXES.has(text[0])) text = `'${text}`
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`
  return text
}

/** RFC 4180 with a UTF-8 BOM and CRLF line endings — Windows Excel
 *  opens the file directly. NULL → \N, empty string → empty field. */
export function toCsv(columns: string[], rows: unknown[][]): string {
  const lines = [columns.map(csvField).join(',')]
  for (const row of rows) lines.push(row.map(csvField).join(','))
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}

function jsonRecord(columns: string[], row: unknown[]): string {
  // Manual assembly: Object keys would re-order numeric-looking column
  // names; the record must keep the result column order.
  const body = columns
    .map((name, index) => `${JSON.stringify(name)}:${JSON.stringify(row[index] ?? null)}`)
    .join(',')
  return `{${body}}`
}

/** A record array, one record per line; null keeps its JSON type and
 *  the empty string stays a string. */
export function toJsonRecords(columns: string[], rows: unknown[][]): string {
  if (rows.length === 0) return '[]\n'
  const records = rows.map((row) => `  ${jsonRecord(columns, row)}`)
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

/** Save in-memory text as a download (the Loaded export path). */
export function downloadTextFile(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url))
}
