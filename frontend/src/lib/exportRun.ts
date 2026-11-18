/**
 * Shared export plumbing for every host (table tab quick menu, schema
 * tree, the advanced-export dialog): the desktop save-dialog path pick
 * and the long-bounded server export call.
 */
import { isDesktop } from '@/api/rpc'
import { exportRows, type ExportParams } from '@/api/query'
import type { ExportFormat } from '@/lib/exportData'

/** Open the save dialog preloaded with the file name; null when the
 *  user cancelled or no desktop shell is present. */
export async function pickExportPath(filename: string, format: ExportFormat): Promise<string | null> {
  if (!isDesktop()) return null
  const { Dialogs } = await import('@wailsio/runtime')
  const path = await Dialogs.SaveFile({
    Filename: filename,
    Filters: [{ DisplayName: format.toUpperCase(), Pattern: `*.${format}` }],
  })
  return path || null
}

/** Run the server-side stream; resolves with the row count. The stream
 *  can outlive a normal call, so the timeout is raised accordingly. */
export async function runServerExport(params: ExportParams): Promise<number> {
  const done = await exportRows(params, { timeoutMs: 600_000 })
  return done.rows_written
}
