/** The close-guard risk contributors: every mounted page — and the
 *  window-level sources without a tab (the export window) — registers
 *  its busy/pending contribution here. The merge lives in one place
 *  (the workspace store is written only here), so a page's idle write
 *  can never clobber another contributor's risk on the same tab, and
 *  unmount removes the contribution cleanly. */
import { onScopeDispose, watch } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

interface Contribution {
  busy: () => boolean
  pending: () => number
}

const tabContributions = new Map<string, Map<object, Contribution>>()

/** Declare one risk contribution. With a tab id it joins that tab's
 *  merged tabStatus; without one it counts into the store's window
 *  level overlay (the app-exit handshake reads both). */
export function useRiskGuard(
  tabId: string | undefined,
  busy: () => boolean,
  pending: () => number,
): void {
  const store = useWorkspaceStore()
  if (tabId === undefined) {
    // The overlay counts the window-level contributions currently at
    // risk; the counter adjusts by each change (now − last), staying
    // exact across mount, change, and dispose.
    let last = 0
    const atRisk = () => (busy() || pending() > 0 ? 1 : 0)
    watch(
      atRisk,
      (now) => {
        store.overlayRisk += now - last
        last = now
      },
      { immediate: true },
    )
    onScopeDispose(() => {
      store.overlayRisk -= last
    })
    return
  }

  let contributions = tabContributions.get(tabId)
  if (!contributions) {
    contributions = new Map()
    tabContributions.set(tabId, contributions)
  }
  const key = {}
  contributions.set(key, { busy, pending })

  const recompute = () => {
    let mergedBusy = false
    let mergedPending = 0
    for (const contribution of contributions!.values()) {
      mergedBusy = mergedBusy || contribution.busy()
      mergedPending += contribution.pending()
    }
    store.setTabStatus(tabId, { busy: mergedBusy, pending: mergedPending })
  }
  watch([busy, pending], recompute, { immediate: true })

  onScopeDispose(() => {
    contributions!.delete(key)
    if (contributions!.size === 0) {
      tabContributions.delete(tabId)
      store.clearTabStatus(tabId)
      return
    }
    recompute()
  })
}
