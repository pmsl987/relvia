/**
 * Command palette assembly: commands come from the shared registry,
 * table entries from the session-cached index (loaded on first open),
 * and double-Shift summons it (the Search Everywhere convention).
 * Action payloads go through the shell's menu dispatch, so both
 * entrances share one execution path. Extracted so the shell stays
 * assembly.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PaletteItem } from '@/components/ui/UiCommandPalette.vue'
import { paletteCommands, type MenuAction } from '@/lib/commands'
import { ensureTableIndex, type TableRef } from '@/components/shell/useTableIndex'
import { useWorkspaceStore } from '@/stores/workspace'

type PalettePayload = { kind: 'action'; action: MenuAction } | { kind: 'table'; table: TableRef }

export function useCommandPalette(options: { runAction: (action: MenuAction) => void }) {
  const { t } = useI18n()
  const workspace = useWorkspaceStore()

  const paletteOpen = ref(false)
  const tableIndex = ref<TableRef[]>([])

  const paletteItems = computed<PaletteItem[]>(() => [
    ...paletteCommands().map((entry) => ({
      id: `cmd:${entry.id}`,
      title: t(entry.titleKey),
      label: entry.action.shortcut,
      group: t(entry.groupKey),
      planned: entry.action.planned,
      payload: { kind: 'action', action: entry.action } satisfies PalettePayload,
    })),
    ...tableIndex.value.map((table) => ({
      id: `tbl:${table.connectionId}:${table.schema}.${table.table}`,
      title: `${table.schema}.${table.table}`,
      label: table.connectionName,
      group: t('palette.tables'),
      payload: { kind: 'table', table } satisfies PalettePayload,
    })),
  ])

  watch(paletteOpen, (open) => {
    if (open) void ensureTableIndex().then((tables) => (tableIndex.value = tables))
  })

  function onPaletteRun(item: PaletteItem): void {
    const payload = item.payload as PalettePayload
    if (payload.kind === 'action') {
      options.runAction(payload.action)
      return
    }
    workspace.openTable(payload.table.connectionId, payload.table.schema, payload.table.table)
  }

  // Double-Shift summons the palette; any other keypress resets the
  // pairing window so shift-letter typing never trips it.
  let lastShiftAt = 0
  function onGlobalKeydown(event: KeyboardEvent): void {
    if (event.key === 'Shift' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (event.repeat) return
      if (event.timeStamp - lastShiftAt < 300) {
        lastShiftAt = 0
        paletteOpen.value = !paletteOpen.value
        return
      }
      lastShiftAt = event.timeStamp
      return
    }
    lastShiftAt = 0
  }

  onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onGlobalKeydown))

  return { paletteOpen, paletteItems, onPaletteRun }
}
