/**
 * Command palette assembly: commands come from the shared registry,
 * table entries from the catalog store, and double-Shift opens it (the
 * Search Everywhere convention). Action payloads go through the shell's
 * menu dispatch, so both entrances share one execution path. Extracted
 * so the shell stays assembly.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PaletteItem } from '@/components/ui/UiCommandPalette.vue'
import { paletteCommands, type MenuAction } from '@/lib/commands'
import { listConnections, type ConnConfig } from '@/api/connection'
import { isSystemSchema } from '@/api/metadata'
import { useCatalogStore } from '@/stores/catalog'
import { useWorkspaceStore } from '@/stores/workspace'

export interface TableRef {
  connectionId: string
  connectionName: string
  schema: string
  table: string
}

type PalettePayload = { kind: 'action'; action: MenuAction } | { kind: 'table'; table: TableRef }

export function useCommandPalette(options: { runAction: (action: MenuAction) => void }) {
  const { t } = useI18n()
  const workspace = useWorkspaceStore()
  const catalog = useCatalogStore()

  const paletteOpen = ref(false)
  const connections = ref<ConnConfig[]>([])

  /** Tables of every indexed connection joined with their names —
   *  Search Everywhere's global scope. System schemas stay out; they
   *  are noise for "quickly open a table". Reads the catalog
   *  reactively, so entries appear as their loads land. */
  const paletteTables = computed<TableRef[]>(() =>
    connections.value
      .filter((connection) => catalog.schemasByConnection[connection.id])
      .flatMap((connection) =>
        catalog
          .namesOfConnection(connection.id)
          .filter((entry) => !isSystemSchema(entry.schema))
          .map((entry): TableRef => ({
            connectionId: connection.id,
            connectionName: connection.name,
            schema: entry.schema,
            table: entry.name,
          })),
      )
      .sort((a, b) => `${a.schema}.${a.table}`.localeCompare(`${b.schema}.${b.table}`)),
  )

  const paletteItems = computed<PaletteItem[]>(() => [
    ...paletteCommands().map((entry) => ({
      id: `cmd:${entry.id}`,
      title: t(entry.titleKey),
      label: entry.action.shortcut,
      group: t(entry.groupKey),
      planned: entry.action.planned,
      payload: { kind: 'action', action: entry.action } satisfies PalettePayload,
    })),
    ...paletteTables.value.map((table) => ({
      id: `tbl:${table.connectionId}:${table.schema}.${table.table}`,
      title: `${table.schema}.${table.table}`,
      label: table.connectionName,
      group: t('palette.tables'),
      payload: { kind: 'table', table } satisfies PalettePayload,
    })),
  ])

  // Opening ensures every connection's catalog entry: the loads run in
  // parallel and nothing awaits them — a slow or dead connection must
  // not stall the palette. Entries land in the list as they arrive; an
  // incomplete entry (the name fetch failed, here or in the tree) is
  // retried by the next open, so nothing failed is ever cached. A
  // failed connection listing keeps the previous open's list instead of
  // wiping it.
  watch(paletteOpen, (open) => {
    if (!open) return
    void (async () => {
      const loaded = await listConnections().catch(() => null)
      if (!loaded) return
      connections.value = loaded
      for (const connection of loaded) {
        if (catalog.entryComplete(connection.id)) continue
        void catalog.load(connection.id)
      }
    })()
  })

  function onPaletteRun(item: PaletteItem): void {
    const payload = item.payload as PalettePayload
    if (payload.kind === 'action') {
      options.runAction(payload.action)
      return
    }
    workspace.openTable(payload.table.connectionId, payload.table.schema, payload.table.table)
  }

  // Double-Shift opens the palette; any other keypress resets the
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
