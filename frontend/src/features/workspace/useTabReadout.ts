import { onScopeDispose, watch } from 'vue'
import type { ComputedRef } from 'vue'
import type { ReadoutEntry } from '@/components/ui/readoutBar'
import { useWorkspaceStore } from '@/stores/workspace'

/**
 * Publishes a page's readout entries to the workspace store — the
 * window footer shows the active tab's first non-empty entry
 * (priority is array order, the rule UiReadoutBar renders by).
 * An empty selection clears the tab's line; unmount clears too, so
 * a closed tab leaves no stale entry behind.
 */
export function useTabReadout(tabId: string, entries: ComputedRef<ReadoutEntry[]>): void {
  const workspace = useWorkspaceStore()
  watch(
    entries,
    (list) => {
      const entry = list.find((item) => item.text !== '') ?? null
      // The computed rebuilds its array on every dependency touch; a
      // same-line write would still swap in a fresh object and make
      // the shell re-render for an unchanged line.
      const current = workspace.tabReadout[tabId]
      if (current?.text === entry?.text && current?.tone === entry?.tone) return
      workspace.setTabReadout(tabId, entry)
    },
    { immediate: true },
  )
  onScopeDispose(() => workspace.clearTabReadout(tabId))
}
