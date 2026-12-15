/**
 * Search sources: the panel's extension point. A source declares the
 * entries it contributes and owns what running one does — the panel
 * reads only display fields, and the assembly dispatches a run back to
 * the owning source, so a payload type never crosses that line. A
 * source binds its behavior to the entry objects it built (a WeakMap
 * keyed by the object), which works because the assembly adds the
 * source stamp in place and hands the same object back on run. Three
 * sources today: menu commands, saved-but-unopened connections, and
 * the tables of opened connections. All three read local state only;
 * the panel never touches an instance — its corpus is what the tree's
 * open gesture already brought in.
 */
import { watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SearchItem } from '@/components/ui/UiSearchPanel.vue'
import { searchCommands, type MenuAction } from '@/lib/commands'
import { listConnections, type ConnConfig } from '@/api/connection'
import { isSystemSchema } from '@/api/metadata'
import { useCatalogStore } from '@/stores/catalog'
import { useWorkspaceStore } from '@/stores/workspace'

/** What a source builds: the panel's item minus the source stamp —
 *  the assembly adds sourceId when flattening. */
export type SearchEntry = Omit<SearchItem, 'sourceId'>

export interface SearchSource {
  id: string
  /** Entries contributed to the corpus; re-read on every recompute. */
  entries: () => SearchEntry[]
  /** Runs one of this source's items — the entry as built, plus the
   *  source stamp. */
  run: (item: SearchItem) => void
}

/** Menu commands, flattened from the registry the menubar renders.
 *  The shortcut rides as a keyword, so "ctrl" finds a command too.
 *  Planned entries stay listed dimmed as the feature catalog; running
 *  one lands on the shell's dispatch, which shows the planned notice. */
export function commandSearchSource(options: {
  runAction: (action: MenuAction) => void
}): SearchSource {
  const { t } = useI18n()
  const actions = new WeakMap<object, MenuAction>()
  return {
    id: 'commands',
    entries: () =>
      searchCommands()
        .filter((command) => command.action.key !== 'globalSearch')
        .map((command) => {
        const entry: SearchEntry = {
          id: `cmd:${command.id}`,
          title: t(command.titleKey),
          label: command.action.shortcut,
          labelMono: Boolean(command.action.shortcut),
          keywords: command.action.shortcut,
          kind: 'command',
          group: t(command.groupKey),
          planned: command.action.planned,
        }
        actions.set(entry, command.action)
        return entry
      }),
    run: (item) => {
      const action = actions.get(item)
      if (action) options.runAction(action)
    },
  }
}

/** Saved connections the tree has not opened yet: names and hosts come
 *  off the saved configs (a local read, no instance access). Running
 *  one opens the instance through the tree's own gesture (the
 *  authorized fetch) and the panel stays open — the connection's
 *  tables join the corpus as the load lands. Host and port ride as
 *  keywords. */
export function connectionSearchSource(options: {
  open: Ref<boolean>
  connections: Ref<ConnConfig[]>
  openConnection: (connectionId: string) => void
}): SearchSource {
  const { t } = useI18n()
  const catalog = useCatalogStore()
  const ids = new WeakMap<object, string>()
  // The saved-config list refreshes per open so renames and deletions
  // show; a failed read keeps the previous open's list.
  watch(options.open, (open) => {
    if (!open) return
    void listConnections()
      .then((loaded) => (options.connections.value = loaded))
      .catch(() => {})
  })
  return {
    id: 'connections',
    entries: () =>
      options.connections.value
        .filter((connection) => !catalog.schemasByConnection[connection.id])
        .map((connection) => {
          const entry: SearchEntry = {
            id: `conn:${connection.id}`,
            title: connection.name,
            label: `${connection.host}:${connection.port}`,
            labelMono: true,
            keywords: `${connection.host}:${connection.port}`,
            kind: 'connection',
            group: t('search.connections'),
            keepOpen: true,
          }
          ids.set(entry, connection.id)
          return entry
        }),
    run: (item) => {
      const id = ids.get(item)
      if (id !== undefined) options.openConnection(id)
    },
  }
}

/** Tables of every tree-opened connection, joined with their names —
 *  the local corpus, whatever the session has already loaded. System
 *  schemas stay out; they are noise for "quickly open a table". One
 *  pass over the catalog in its key order — connection open order,
 *  stable within the session; the store files the server response
 *  as-is (the tree normalizes at its own read side), and rank ordering
 *  reorders matches anyway, so the render cap cuts the ranked list's
 *  prefix and typing is the path to anything past it. The connection
 *  name rides as a keyword, so a query picks a table through its
 *  connection. */
export function tableSearchSource(options: { connections: Ref<ConnConfig[]> }): SearchSource {
  const { t } = useI18n()
  const catalog = useCatalogStore()
  const workspace = useWorkspaceStore()
  const refs = new WeakMap<object, { connectionId: string; schema: string; table: string }>()
  return {
    id: 'tables',
    entries: () => {
      const byId = new Map(
        options.connections.value
          .filter((connection) => catalog.schemasByConnection[connection.id])
          .map((connection) => [connection.id, connection]),
      )
      const entries: SearchEntry[] = []
      for (const [key, tables] of Object.entries(catalog.tablesBySchema)) {
        const connection = byId.get(key.slice(0, key.indexOf(':')))
        if (!connection) continue
        for (const entry of tables) {
          if (isSystemSchema(entry.schema)) continue
          const built: SearchEntry = {
            id: `tbl:${connection.id}:${entry.schema}.${entry.name}`,
            title: entry.name,
            label: `${entry.schema} · ${connection.name}`,
            keywords: `${entry.schema}.${entry.name} ${connection.name}`,
            kind: 'table',
            group: t('search.tables'),
            mono: true,
          }
          refs.set(built, {
            connectionId: connection.id,
            schema: entry.schema,
            table: entry.name,
          })
          entries.push(built)
        }
      }
      return entries
    },
    run: (item) => {
      const ref = refs.get(item)
      if (ref) workspace.openTable(ref.connectionId, ref.schema, ref.table)
    },
  }
}
