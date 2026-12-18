/**
 * The export vocabulary the wizard and the run path share: the format
 * word, the NULL literals, each writer's option shapes, and the
 * download file name. The encoding rules live on the Go side — the
 * writer owns them (internal/driver/mysql/export.go's exportRules
 * comment states the rules), and the Go export tests pin them; the
 * frontend mirrors no encoder.
 */

export type ExportFormat = 'csv' | 'json' | 'xlsx' | 'sql'

/** The NULL literals of the export contract (EMPTY = empty field,
 *  indistinguishable from an empty string — the writer's choice). */
export type NullLiteral = '\\N' | 'NULL' | 'EMPTY'

export interface CsvOptions {
  delimiter?: string
  nullLiteral?: NullLiteral
  formulaGuard?: boolean
  bom?: boolean
  header?: boolean
  /** The file's byte-level encoding (the Go writer's layer). */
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

/** `{schema}_{table}.{ext}` — no timestamp: a collision numbers
 *  beside the taken name, visible instead of hidden in
 *  a fresh stamp. */
export function exportFileName(schema: string, table: string, format: ExportFormat): string {
  return `${schema}_${table}.${format}`
}
