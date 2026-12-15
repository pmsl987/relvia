/**
 * Search panel assembly: sources declare their entries and actions
 * (searchSources — the panel's extension point); the assembly owns the
 * double-Shift hotkey (the Search Everywhere convention), flattens the
 * sources into the panel's corpus, and dispatches a run to the source
 * an entry came from. Extracted so the shell stays assembly.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { SearchItem } from '@/components/ui/UiSearchPanel.vue'
import type { MenuAction } from '@/lib/commands'
import type { ConnConfig } from '@/api/connection'
import {
  commandSearchSource,
  connectionSearchSource,
  tableSearchSource,
  type SearchSource,
} from './searchSources'

export function useSearchPanel(options: {
  runAction: (action: MenuAction) => void
  /** Run for a connection entry: opens the instance through the tree's
   *  own gesture (the authorized fetch). The panel stays open — the
   *  connection's tables appear as their load lands. */
  openConnection: (connectionId: string) => void
}) {
  const searchOpen = ref(false)

  // The saved-connection configs both connection-reading sources join
  // against: the connection source lists the not-opened ones, the
  // table source labels its rows with the owning connection's name.
  const connections = ref<ConnConfig[]>([])

  const sources: SearchSource[] = [
    commandSearchSource({ runAction: options.runAction }),
    connectionSearchSource({
      open: searchOpen,
      connections,
      openConnection: options.openConnection,
    }),
    tableSearchSource({ connections }),
  ]

  // The assembly adds sourceId to each entry in place, so the object a
  // run receives is the one the source built; the dispatch finds the
  // owner by that field.
  const items = computed<SearchItem[]>(() => {
    if (!searchOpen.value) return []
    return sources.flatMap((source) =>
      source.entries().map((entry) => Object.assign(entry, { sourceId: source.id })),
    )
  })

  function runEntry(item: SearchItem): void {
    sources.find((source) => source.id === item.sourceId)?.run(item)
  }

  // Double-Shift opens the panel; any other keypress resets the
  // pairing window so shift-letter typing never trips it.
  let lastShiftAt = 0
  function onGlobalKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return
    if (event.key === 'Shift' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (event.repeat) return
      if (event.timeStamp - lastShiftAt < 300) {
        lastShiftAt = 0
        searchOpen.value = !searchOpen.value
        return
      }
      lastShiftAt = event.timeStamp
      return
    }
    lastShiftAt = 0
  }

  onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
  onUnmounted(() => window.removeEventListener('keydown', onGlobalKeydown))

  return { searchOpen, items, runEntry }
}
