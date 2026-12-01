import { onBeforeUnmount, onMounted } from 'vue'
import type { ComputedRef, Ref } from 'vue'

/** The edit session's verb-surface contract: what an edit verb bar
 *  reads and drives. Hosts assemble it from their session's state and
 *  page-level gates; the vocabulary grows by contract revision, not
 *  by call sites. */
export interface EditSessionContract {
  /** The staged change count the commit verbs gate on. */
  pending: ComputedRef<number>
  /** True while an apply is in flight — the stop verb's window. */
  applying: Ref<boolean>
  canApply: ComputedRef<boolean>
  canDiscard: ComputedRef<boolean>
  canUndo: ComputedRef<boolean>
  canRedo: ComputedRef<boolean>
  apply(): Promise<void>
  discard(): void
  stop(): void
  undo(): void
  redo(): void
}

/** The keydown handler the undo wiring mounts: Ctrl/Cmd+Z drives the
 *  contract's undo stack, Ctrl/Cmd+Y its redo; an editable target
 *  keeps the input's native undo. */
export function undoKeydown(
  contract: () => EditSessionContract | null,
  enabled: () => boolean,
): (event: KeyboardEvent) => void {
  return (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey) return
    if (!enabled()) return
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return
    const session = contract()
    if (session === null) return
    if (event.key === 'z') {
      if (!session.canUndo.value) return
      event.preventDefault()
      session.undo()
    } else if (event.key === 'y') {
      if (!session.canRedo.value) return
      event.preventDefault()
      session.redo()
    }
  }
}

/** Ctrl/Cmd+Z and Ctrl/Cmd+Y drive the contract's undo stack. A
 *  KeepAlive-deactivated tab keeps its document listener — `enabled`
 *  answers for the active tab. */
export function useUndoKeys(
  contract: () => EditSessionContract | null,
  enabled: () => boolean,
): void {
  const onKeydown = undoKeydown(contract, enabled)
  onMounted(() => document.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
}
