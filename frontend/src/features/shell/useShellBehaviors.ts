/**
 * App-shell side effects: the global context-menu override, the
 * history sentinel (mouse-back becomes tab-back), the WebView2 cursor
 * workaround, and the version/memory readouts. Collected here so the
 * shell component stays assembly, not behavior. The shell never
 * unmounts, but every listener still pairs its removal — the
 * discipline costs nothing and survives refactors.
 */
import { onMounted, onUnmounted, ref } from 'vue'
import { isDesktop, rpc } from '@/api/rpc'
import { useWorkspaceStore } from '@/stores/workspace'

interface MemoryStats {
  rss_bytes: number
  heap_bytes: number
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return ''
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB'
  return Math.round(bytes / 1024 ** 2) + ' MB'
}

export function useShellBehaviors() {
  const workspace = useWorkspaceStore()

  // The app shell owns the context menu: the browser default (back /
  // save page as / …) breaks the tool feel, and custom menus (tree,
  // canvas) render on top of this. Form fields keep the native menu
  // for copy/paste.
  const onContextMenu = (event: MouseEvent) => {
    if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
  }

  // History sentinel: the app is a SPA with one URL, so the mouse back
  // button would otherwise leave the app. One pushed state + re-pushing
  // on popstate turns "back" into app navigation (previous table tab)
  // and swallows it when there is none.
  const onPopState = () => {
    const backTabId = workspace.backTab()
    if (backTabId) workspace.activateTab(backTabId)
    window.history.pushState({ kingfisher: true }, '')
  }

  // WebView2 quirk: after hovering the window resize border, the cursor
  // stays in resize shape until the hovered element's CSS cursor
  // keyword changes. mouseenter from the NC border is unreliable, so
  // alternate between two visually-identical keywords on every
  // mousemove — the constant value change forces the engine to
  // re-apply the cursor. Child elements with explicit cursors win.
  let cursorFlip = false
  const onCursorFix = () => {
    // A plain browser does not have the quirk — a cursor style write
    // on every mousemove is pure cost there.
    if (!isDesktop()) return
    // Skip while a component holds the cursor (e.g. a drag sets
    // col-resize via data-cursor-lock).
    if (document.body.dataset.cursorLock) return
    document.body.style.cursor = cursorFlip ? 'default' : 'auto'
    cursorFlip = !cursorFlip
  }

  // Version handshake + readouts: the Go process's resident set
  // (desktop only — in the web form the server process is remote) plus
  // the JS heap, on a slow poll.
  const backendVersion = ref('')
  const backendMemory = ref('')
  const jsMemory = ref('')
  let memoryTimer: number | undefined

  const readJsHeap = (): string => {
    const perf = performance as Performance & { memory?: { usedJSHeapSize: number } }
    return formatBytes(perf.memory?.usedJSHeapSize ?? 0)
  }

  async function pollMemory(): Promise<void> {
    jsMemory.value = readJsHeap()
    if (!isDesktop()) return
    try {
      const stats = await rpc<MemoryStats>('system.memory')
      backendMemory.value = formatBytes(stats.rss_bytes)
    } catch {
      backendMemory.value = ''
    }
  }

  onMounted(() => {
    document.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('popstate', onPopState)
    window.addEventListener('mousemove', onCursorFix)
    window.history.pushState({ kingfisher: true }, '')
    void (async () => {
      try {
        backendVersion.value = (await rpc<{ version: string }>('system.ping')).version
      } catch {
        backendVersion.value = ''
      }
    })()
    void pollMemory()
    memoryTimer = window.setInterval(() => void pollMemory(), 5000)
  })

  onUnmounted(() => {
    document.removeEventListener('contextmenu', onContextMenu)
    window.removeEventListener('popstate', onPopState)
    window.removeEventListener('mousemove', onCursorFix)
    window.clearInterval(memoryTimer)
  })

  return { backendVersion, backendMemory, jsMemory }
}
