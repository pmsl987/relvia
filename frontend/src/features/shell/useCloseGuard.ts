/**
 * Window-close guards. The browser path flips the native beforeunload
 * confirm while any tab holds unsaved work; the desktop path answers
 * the Go close hook instead (a clean workspace closes, a dirty one
 * defers to the quit dialog in WorkspaceView). Extracted so the shell
 * stays assembly.
 */
import { onMounted, onUnmounted } from 'vue'
import { desktopAllowClose, desktopOnCloseRequested, isDesktop } from '@/api/rpc'
import { useWorkspaceStore } from '@/stores/workspace'

export function useCloseGuard() {
  const workspace = useWorkspaceStore()

  // Staged edits and in-flight queries die on reload or window close;
  // flip the native confirm while any tab holds work. The desktop shell
  // has its own handshake (below), so it stays out.
  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (isDesktop()) return
    if (!workspace.anyTabAtRisk) return
    event.preventDefault()
    event.returnValue = ''
  }

  let offCloseRequested: (() => void) | undefined

  onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
    offCloseRequested = desktopOnCloseRequested(() => {
      if (workspace.anyTabAtRisk) workspace.closeWindowRequested = true
      else void desktopAllowClose()
    })
  })
  onUnmounted(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    offCloseRequested?.()
  })
}
