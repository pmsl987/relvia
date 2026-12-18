/**
 * One table panel's load lifecycle: the generation guard over the
 * panel's own fetch (a tab switch invalidates late arrivals), the
 * identity watch, and the structure-apply refetch — the structure
 * editor's apply runs statements against this table, so the shown
 * content re-fetches (same generation guard as a context switch).
 */
import { ref, watch, type Ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

export function useTablePanelLoad(
  props: { connectionId: string; schema: string; table: string },
  fetcher: (current: () => boolean) => Promise<void>,
): { loading: Ref<boolean>; error: Ref<string>; load: () => Promise<void> } {
  const loading = ref(false)
  const error = ref('')
  let generation = 0

  async function load(): Promise<void> {
    const stamp = ++generation
    const current = () => stamp === generation
    error.value = ''
    loading.value = true
    try {
      await fetcher(current)
    } catch (e) {
      if (!current()) return
      error.value = String(e)
    } finally {
      if (current()) loading.value = false
    }
  }

  watch(() => [props.connectionId, props.schema, props.table], () => void load(), { immediate: true })

  const workspace = useWorkspaceStore()
  watch(
    () => workspace.structureApplied?.seq,
    (seq, previous) => {
      const applied = workspace.structureApplied
      if (
        seq === undefined ||
        seq === previous ||
        !applied ||
        applied.connectionId !== props.connectionId ||
        applied.schema !== props.schema ||
        applied.table !== props.table
      ) {
        return
      }
      void load()
    },
  )

  return { loading, error, load }
}
