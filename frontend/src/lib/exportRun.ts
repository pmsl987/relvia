/**
 * Shared export plumbing for every host (table tab quick menu, schema
 * tree, the advanced-export dialog). The full-set export picks its
 * channel by shell: the desktop streams server-side into a save-dialog
 * path; the browser pages the query channel client-side and downloads.
 */
import { isDesktop } from '@/api/rpc'
import { uuid } from '@/lib/id'
import type { QueryLease } from '@/lib/queryLease'
import { executeQuery, exportRows, type Cursor, type ExportWireOptions, type ResultColumn } from '@/api/query'
import {
  downloadTextFile,
  toCsv,
  toJsonRecords,
  type CsvOptions,
  type ExportFormat,
  type JsonOptions,
} from '@/lib/exportData'

/** Open the desktop save dialog preloaded with the file name; null
 *  when the user cancelled or no desktop shell is present. */
async function pickExportPath(filename: string, format: ExportFormat): Promise<string | null> {
  if (!isDesktop()) return null
  const { Dialogs } = await import('@wailsio/runtime')
  const path = await Dialogs.SaveFile({
    Filename: filename,
    Filters: [{ DisplayName: format.toUpperCase(), Pattern: `*.${format}` }],
  })
  return path || null
}

/** The export target path from the window's directory and file name;
 *  the desktop shell is Windows-first, so the separator is fixed. */
export function assemblePath(dir: string, fileName: string): string {
  return `${dir.replace(/[\\/]+$/, '')}\\${fileName}`
}

/** Run the server-side stream into an already-assembled path (the
 *  export window); resolves with the row count and the path actually
 *  written — a taken target takes a sequence suffix. The stream has
 *  no wall-clock cap: the caller's lease is the reclaim path. The
 *  caller owns exportId (the Stop verb cancels it) and may override
 *  the wire options (the confirmed overwrite of the quick path). */
export async function exportToPath(
  lease: QueryLease,
  target: Omit<ExportTarget, 'filename'> & { path: string },
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions } = {},
  overrides: { exportId?: string; wire?: ExportWireOptions } = {},
): Promise<{ count: number; path: string }> {
  const exportId = overrides.exportId ?? uuid()
  const done = await lease.run(exportId, () =>
    exportRows({
      conn_id: target.conn_id,
      schema: target.schema,
      table: target.table,
      where: target.where,
      order: target.order,
      format,
      path: target.path,
      options: overrides.wire ?? toWireOptions(format, options),
      query_id: exportId,
    }),
  )
  return { count: done.rows_written, path: done.path }
}

/** The full match set of one target, paged through the query channel
 *  and downloaded by the browser (the export window's browser path;
 *  the browser's server-stream channel is not wired yet). */
export async function exportToDownload(
  target: ExportTarget,
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions } = {},
): Promise<{ count: number }> {
  const page = await fetchAllMatching(target)
  const names = page.columns.map((column) => column.name)
  const content =
    format === 'csv'
      ? toCsv(names, page.rows, options.csv)
      : toJsonRecords(names, page.rows, options.json)
  downloadTextFile(target.filename, content, format === 'csv' ? 'text/csv' : 'application/json')
  return { count: page.rows.length }
}

/** The full match set of one target, paged through the query channel
 *  (keyset while the order allows, offset windows otherwise). */
export interface ExportTarget {
  conn_id: string
  schema: string
  table: string
  where?: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
  filename: string
}

const FETCH_PAGE = 1000

async function fetchAllMatching(target: ExportTarget): Promise<{ columns: ResultColumn[]; rows: unknown[][] }> {
  const rows: unknown[][] = []
  let columns: ResultColumn[] = []
  let cursor: Cursor | undefined
  let offset = 0
  for (;;) {
    const page = await executeQuery({
      conn_id: target.conn_id,
      schema: target.schema,
      table: target.table,
      where: target.where,
      order: target.order,
      cursor,
      page: { offset, limit: FETCH_PAGE },
    })
    if (columns.length === 0) columns = page.columns
    rows.push(...page.rows)
    if (page.rows.length < FETCH_PAGE) break
    cursor = cursorAfter(page.columns, page.rows, target.order ?? [])
    offset = cursor ? 0 : rows.length
  }
  return { columns, rows }
}

/** Keyset position after the last row; null when an order column is
 *  missing from the result or holds NULL (the row constructor would
 *  drop rows) — the caller falls back to offset windows. */
function cursorAfter(
  columns: ResultColumn[],
  rows: unknown[][],
  order: { column: string; dir: 'asc' | 'desc' }[],
): Cursor | undefined {
  const last = rows[rows.length - 1]
  if (!last || order.length === 0) return undefined
  const values: unknown[] = order.map((term) => {
    const index = columns.findIndex((column) => column.name === term.column)
    return index === -1 ? undefined : last[index]
  })
  if (values.some((value) => value === null || value === undefined)) return undefined
  return { columns: order.map((term) => term.column), values }
}

function toWireOptions(format: ExportFormat, options: { csv?: CsvOptions; json?: JsonOptions }): ExportWireOptions {
  if (format === 'json') return { indent: options.json?.indent }
  const csv = options.csv ?? {}
  const wire: ExportWireOptions = {}
  if (csv.delimiter) wire.delimiter = csv.delimiter as ',' | ';' | '\t'
  if (csv.nullLiteral) wire.null_literal = csv.nullLiteral
  if (csv.formulaGuard !== undefined) wire.formula_guard = csv.formulaGuard
  if (csv.bom !== undefined) wire.bom = csv.bom
  if (csv.header !== undefined) wire.header = csv.header
  return wire
}

export type ExportOutcome =
  | { kind: 'saved'; count: number; path: string }
  | { kind: 'downloaded'; count: number }
  | { kind: 'cancelled' }

/** Export the full match set under the shell's channel: desktop saves
 *  server-side into a save-dialog path (the stream travels under the
 *  caller's lease — closing the host stops the renewal and the server
 *  reaps the run); browser pages client-side and downloads (page-sized
 *  queries with no query_id — there is no server-side orphan). */
export async function exportFullSet(
  lease: QueryLease,
  target: ExportTarget,
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions } = {},
): Promise<ExportOutcome> {
  if (isDesktop()) {
    const path = await pickExportPath(target.filename, format)
    if (!path) return { kind: 'cancelled' }
    // The dialog's replace prompt is the user's explicit overwrite —
    // pass it through so the server writes in place instead of
    // numbering beside.
    const { count, path: written } = await exportToPath(
      lease,
      { ...target, path },
      format,
      options,
      { wire: { ...toWireOptions(format, options), overwrite: true } },
    )
    return { kind: 'saved', count, path: written }
  }
  const { count } = await exportToDownload(target, format, options)
  return { kind: 'downloaded', count }
}
