/**
 * Command palette assembly: commands come from the shared registry,
 * table entries from the catalog store, and double-Shift opens it (the
 * Search Everywhere convention). Action payloads go through the shell's
 * menu dispatch, so both entrances share one execution path. The
 * palette is a pure local reader: it never touches an instance — its
 * corpus is what the tree's open gesture already brought in, and a
 * not-yet-opened connection appears as a connection entry whose run
 * opens it through the tree (the one authorized fetch). Extracted so
 * the shell stays assembly.
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PaletteItem } from '@/components/ui/UiCommandPalette.vue'
import { paletteCommands, type MenuAction } from '@/lib/commands'
import { listConnections, type ConnConfig } from '@/api/connection'
import { isSystemSchema } from '@/api/metadata'
import { useCatalogStore } from '@/stores/catalog'
import { useWorkspaceStore } from '@/stores/workspace'

interface TableRef {
  connectionId: string
  connectionName: string
  schema: string
  table: string
}

type PalettePayload =
  | { kind: 'action'; action: MenuAction }
  | { kind: 'table'; table: TableRef }
  | { kind: 'connection'; connectionId: string }

export function useCommandPalette(options: {
  runAction: (action: MenuAction) => void
  /** Run for a connection entry: opens the instance through the tree's
   *  own gesture (the authorized fetch). The palette stays open — the
   *  connection's tables appear as their load lands. */
  openConnection: (connectionId: string) => void
}) {
  const { t } = useI18n()
  const workspace = useWorkspaceStore()
  const catalog = useCatalogStore()

  const paletteOpen = ref(false)
  const connections = ref<ConnConfig[]>([])

  /** Tables of every tree-opened connection, joined with their names —
   *  the local corpus, whatever the session has already loaded. System
   *  schemas stay out; they are noise for "quickly open a table". One
   *  pass over the catalog in its key order — connection open order,
   *  stable within the session. No sort: the store files the server
   *  response as-is (the tree normalizes at its own read side), and a
   *  corpus-wide sort on every landing would stutter the open window on
   *  a many-connection workspace. The render cap cuts this order's
   *  prefix; typing is the path to anything past it. */
  const paletteTables = computed<TableRef[]>(() => {
    const byId = new Map(
      connections.value
        .filter((connection) => catalog.schemasByConnection[connection.id])
        .map((connection) => [connection.id, connection]),
    )
    const refs: TableRef[] = []
    for (const [key, tables] of Object.entries(catalog.tablesBySchema)) {
      const connection = byId.get(key.slice(0, key.indexOf(':')))
      if (!connection) continue
      for (const entry of tables) {
        if (isSystemSchema(entry.schema)) continue
        refs.push({
          connectionId: connection.id,
          connectionName: connection.name,
          schema: entry.schema,
          table: entry.name,
        })
      }
    }
    return refs
  })

  const paletteItems = computed<PaletteItem[]>(() => [
    ...paletteCommands().map((entry) => ({
      id: `cmd:${entry.id}`,
      title: t(entry.titleKey),
      label: entry.action.shortcut,
      group: t(entry.groupKey),
      planned: entry.action.planned,
      payload: { kind: 'action', action: entry.action } satisfies PalettePayload,
    })),
    // Connections the tree has not opened yet: names and hosts are the
    // saved configs (local), not instance data. Running one opens the
    // instance through the tree and stays open — its tables join the
    // list as the load lands.
    ...connections.value
      .filter((connection) => !catalog.schemasByConnection[connection.id])
      .map((connection) => ({
        id: `conn:${connection.id}`,
        title: connection.name,
        label: `${connection.host}:${connection.port}`,
        group: t('palette.connections'),
        keepOpen: true,
        payload: {
          kind: 'connection',
          connectionId: connection.id,
        } satisfies PalettePayload,
      })),
    ...paletteTables.value.map((table) => ({
      id: `tbl:${table.connectionId}:${table.schema}.${table.table}`,
      title: `${table.schema}.${table.table}`,
      label: table.connectionName,
      group: t('palette.tables'),
      payload: { kind: 'table', table } satisfies PalettePayload,
    })),
  ])

  // The connection list is the saved configs — a local read, no
  // instance access. Refreshed per open so renames and deletions show;
  // a failed read keeps the previous open's list.
  watch(paletteOpen, (open) => {
    if (!open) return
    void listConnections()
      .then((loaded) => (connections.value = loaded))
      .catch(() => {})
  })

  function onPaletteRun(item: PaletteItem): void {
    const payload = item.payload as PalettePayload
    if (payload.kind === 'action') {
      options.runAction(payload.action)
      return
    }
    if (payload.kind === 'connection') {
      options.openConnection(payload.connectionId)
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
