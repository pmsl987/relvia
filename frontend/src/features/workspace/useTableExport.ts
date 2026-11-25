/**
 * Export: quick items stream the full match set (current WHERE +
 * order) through the keyset pager; the advanced entry opens the
 * wizard window. Quick items wait for the count sidecar — the total
 * is the promised scope of the export, it lands shortly after the
 * first page. Desktop saves land in a chosen folder — the toast
 * carries the count and path; browser downloads show their own
 * completion UI.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { exportFileName, type ExportFormat } from '@/lib/exportData'
import { useQueryLease } from '@/lib/queryLease'
import { exportFullSet } from '@/lib/exportRun'

/** Anchor the export menu under the button, right edges aligned — the
 *  button lives at the row's right corner, so the menu drops straight
 *  down instead of flying left. */
const EXPORT_MENU_WIDTH = 130

export function useTableExport(
  context: () => {
    connectionId: string
    schema: string
    table: string
    where: string
    order: { column: string; dir: 'asc' | 'desc' }[] | undefined
    result: { columns: { name: string }[]; rows: unknown[][]; total?: number } | null
  },
) {
  const { t } = useI18n()
  // The tab's presence lease: the export stream renews while the tab
  // lives, and the server reaps it when the tab closes.
  const lease = useQueryLease()

  const exportMenu = ref<{ x: number; y: number } | null>(null)

  function onExportClick(event: MouseEvent): void {
    if (exportMenu.value) {
      exportMenu.value = null
      return
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    exportMenu.value = { x: Math.max(rect.right - EXPORT_MENU_WIDTH, 8), y: rect.bottom + 6 }
  }

  const exportNotice = ref<{ message: string; tone: 'attention' | 'success' } | null>(null)
  const exporting = ref(false)
  const exportWizard = ref(false)

  // Quick items wait for the count sidecar — the total is the promised
  // scope of the export.
  const exportAllDisabled = computed(() => context().result?.total === undefined)

  /** The loaded page as the wizard's loaded-scope source. */
  const loadedExportContext = computed(() => {
    const page = context().result
    if (!page) return null
    return { columns: page.columns.map((column) => column.name), rows: page.rows }
  })

  async function exportAll(format: ExportFormat): Promise<void> {
    exportMenu.value = null
    if (exporting.value) return
    const target = context()
    exporting.value = true
    try {
      const outcome = await exportFullSet(
        lease,
        {
          conn_id: target.connectionId,
          schema: target.schema,
          table: target.table,
          where: target.where || undefined,
          order: target.order,
          filename: exportFileName(target.schema, target.table, format),
        },
        format,
      )
      if (outcome.kind === 'saved') {
        exportNotice.value = {
          message: t('exportMenu.done', { count: outcome.count, path: outcome.path }),
          tone: 'success',
        }
      }
    } catch (error) {
      exportNotice.value = {
        message: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
        tone: 'attention',
      }
    } finally {
      exporting.value = false
    }
  }

  return {
    exportMenu,
    onExportClick,
    exportNotice,
    exportWizard,
    exportAllDisabled,
    loadedExportContext,
    exportAll,
  }
}
