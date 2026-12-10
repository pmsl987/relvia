/**
 * Shared export plumbing for every host (table tab quick menu, schema
 * tree, the advanced-export window). Both shells stream server-side:
 * the desktop writes into the caller's chosen path; the browser writes
 * a server temp file and opens the one-shot download it returns.
 */
import { isDesktop } from '@/api/rpc'
import { uuid } from '@/lib/id'
import type { QueryLease } from '@/lib/queryLease'
import { exportRows, type ExportWireOptions } from '@/api/query'
import { type CsvOptions, type ExportFormat, type JsonOptions, type XlsxOptions } from '@/lib/exportData'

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

/** The full match set of one target. */
export interface ExportTarget {
  conn_id: string
  schema: string
  table: string
  where?: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
  filename: string
}

function toWireOptions(
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions },
): ExportWireOptions {
  if (format === 'json') return { indent: options.json?.indent }
  if (format === 'xlsx') {
    // Only the non-default typing crosses the wire; the server
    // default is numeric.
    const wire: ExportWireOptions = {}
    if (options.xlsx?.cellType === 'text') wire.cell_type = 'text'
    return wire
  }
  const csv = options.csv ?? {}
  const wire: ExportWireOptions = {}
  if (csv.delimiter) wire.delimiter = csv.delimiter as ',' | ';' | '\t'
  if (csv.nullLiteral) wire.null_literal = csv.nullLiteral
  if (csv.formulaGuard !== undefined) wire.formula_guard = csv.formulaGuard
  if (csv.bom !== undefined) wire.bom = csv.bom
  if (csv.header !== undefined) wire.header = csv.header
  return wire
}

/** Hand the finished temp export to the browser's download manager:
 *  a same-origin attachment navigation, no bytes through JavaScript. */
export function openDownload(download: string): void {
  const anchor = document.createElement('a')
  anchor.href = download
  anchor.click()
}

/** The export target path from the window's directory and file name;
 *  the desktop shell is Windows-first, so the separator is fixed. */
export function assemblePath(dir: string, fileName: string): string {
  return `${dir.replace(/[\\/]+$/, '')}\\${fileName}`
}

/** Run the server-side stream — the desktop path into an assembled
 *  path, the browser path into a server temp file (the empty path
 *  asks the server for one). Resolves with the row count, the path
 *  actually written — a taken target takes a sequence suffix — and
 *  the browser channel's one-shot download. The stream has no
 *  wall-clock cap: the caller's lease is the reclaim path. The caller
 *  owns exportId (the Stop verb cancels it) and may override the wire
 *  options (the confirmed overwrite of the quick path). */
export async function exportToPath(
  lease: QueryLease,
  target: Omit<ExportTarget, 'filename'> & { path?: string; filename?: string },
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions } = {},
  overrides: { exportId?: string; wire?: ExportWireOptions } = {},
): Promise<{ count: number; path: string; download?: string }> {
  const exportId = overrides.exportId ?? uuid()
  const done = await lease.run(exportId, () =>
    exportRows({
      conn_id: target.conn_id,
      schema: target.schema,
      table: target.table,
      where: target.where,
      order: target.order,
      format,
      path: target.path ?? '',
      filename: target.filename,
      options: overrides.wire ?? toWireOptions(format, options),
      query_id: exportId,
    }),
  )
  return { count: done.rows_written, path: done.path, download: done.download }
}

export type ExportOutcome =
  | { kind: 'saved'; count: number; path: string }
  | { kind: 'downloaded'; count: number }
  | { kind: 'cancelled' }

/** Export the full match set under the shell's channel: desktop saves
 *  server-side into a save-dialog path (the stream travels under the
 *  caller's lease — closing the host stops the renewal and the server
 *  reaps the run); browser writes a server temp file and opens the
 *  attachment download it returns. */
export async function exportFullSet(
  lease: QueryLease,
  target: ExportTarget,
  format: ExportFormat,
  options: { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions } = {},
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
  const { count, download } = await exportToPath(lease, { ...target, path: '' }, format, options)
  openDownload(download ?? '')
  return { kind: 'downloaded', count }
}
