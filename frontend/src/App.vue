<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ScanEye, Settings, TableProperties } from 'lucide-vue-next'
import { isDesktop, rpc } from '@/api/rpc'
import UiButton from '@/components/ui/UiButton.vue'
import UiDock from '@/components/ui/UiDock.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import ConnectionsDialog from '@/features/connections/ConnectionsDialog.vue'
import SettingsDialog from '@/features/settings/SettingsDialog.vue'
import { erTeleport } from '@/features/relations/erTeleport'
import SchemaTree from '@/features/schema-tree/SchemaTree.vue'
import CellPreview from '@/features/workspace/CellPreview.vue'
import DdlPanel from '@/features/workspace/DdlPanel.vue'
import WorkspaceView from '@/features/workspace/WorkspaceView.vue'
import { plannedNoticeText, plannedNoticeVisible, showPlannedNotice } from '@/lib/plannedNotice'
import { useTheme } from '@/lib/theme'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'

const { t } = useI18n()
const { setMode } = useTheme()
const workspace = useWorkspaceStore()

const isDev = import.meta.env.DEV // template expressions cannot host import.meta


const connectionsOpen = ref(false)
const settingsOpen = ref(false)

// --- top menu bar: the stable home for global actions. Entries are
// data (label + action + optional shortcut legend + planned flag) —
// this table is the seed of a future command palette. ---
interface MenuAction {
  key: string
  shortcut?: string
  planned?: boolean
}

interface Menu {
  key: string
  items: MenuAction[]
}

const menus: Menu[] = [
  {
    key: 'file',
    items: [
      { key: 'newQuery', shortcut: 'Ctrl+T' },
      { key: 'closeTab', shortcut: 'Ctrl+W', planned: true },
      { key: 'export', planned: true },
    ],
  },
  {
    key: 'view',
    items: [
      { key: 'themeLight' },
      { key: 'themeDark' },
      { key: 'themeSystem' },
      { key: 'relations' },
      { key: 'ddl' },
    ],
  },
  {
    key: 'tools',
    items: [
      { key: 'connections' },
      { key: 'relations' },
      { key: 'commandPalette', shortcut: 'Ctrl+K', planned: true },
    ],
  },
  {
    key: 'help',
    items: [
      { key: 'shortcuts', planned: true },
      { key: 'about', planned: true },
    ],
  },
]

const openMenu = ref<{ key: string; x: number; y: number } | null>(null)

function onMenuTitleClick(menuKey: string, event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (openMenu.value?.key === menuKey) {
    openMenu.value = null
    return
  }
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

// Menubar convention: once a menu is open, hovering another title
// switches to it without a click.
function onMenuTitleHover(menuKey: string, event: MouseEvent): void {
  if (!openMenu.value || openMenu.value.key === menuKey) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

function runMenuAction(action: MenuAction): void {
  openMenu.value = null
  if (action.planned) {
    showPlannedNotice()
    return
  }
  if (action.key === 'newQuery') {
    const active = workspace.activeTab
    const context =
      active?.kind === 'table' || active?.kind === 'query'
        ? active
        : [...workspace.tabs].reverse().find((tab) => tab.kind === 'table' || tab.kind === 'query')
    if (context) workspace.openQuery(context.connectionId, context.schema)
    return
  }
  if (action.key === 'themeLight' || action.key === 'themeDark' || action.key === 'themeSystem') {
    setMode(action.key.slice(5).toLowerCase() as 'light' | 'dark' | 'system')
    return
  }
  if (action.key === 'connections') {
    connectionsOpen.value = true
    return
  }
  if (action.key === 'ddl') {
    workspace.toggleDock()
    return
  }
  if (action.key === 'relations') {
    workspace.openCanvas()
  }
}

const schemaTree = ref<InstanceType<typeof SchemaTree> | null>(null)

function closeConnections(): void {
  connectionsOpen.value = false
  schemaTree.value?.reloadConnections()
}

// Dev-only routes: #/dev/ui renders the primitives matrix, #/dev/design
// the shape studio. Async components behind a DEV gate keep them out of
// production builds.
const UiCatalog = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/dev/UiCatalog.vue'))
  : null
const DesignStudio = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/design/DesignStudio.vue'))
  : null
const devRoute = ref(import.meta.env.DEV ? location.hash : '')
const onHashChange = () => (devRoute.value = location.hash)
onMounted(() => window.addEventListener('hashchange', onHashChange))

// Sidebar resize (D14): drag the border, clamp 180–400, persisted.
const resizing = ref(false)
function onResizeStart(event: MouseEvent): void {
  event.preventDefault()
  resizing.value = true
}
function onResizeMove(event: MouseEvent): void {
  if (resizing.value) workspace.setSidebarWidth(event.clientX)
}

// The right dock's first view is contextual: it follows the active
// table tab.
const dockTable = computed(() => {
  const tab = workspace.activeTab
  return tab?.kind === 'table' ? tab : undefined
})

// Render-time clamp: the saved width must never eat the main area on a
// narrow window; the preference itself stays untouched.
const viewportWidth = ref(window.innerWidth)
const MIN_MAIN_WIDTH = 480
const effectiveSidebarWidth = computed(() =>
  Math.min(workspace.sidebarWidth, Math.max(180, viewportWidth.value - MIN_MAIN_WIDTH)),
)
function onWindowResize(): void {
  viewportWidth.value = window.innerWidth
}
onMounted(() => window.addEventListener('resize', onWindowResize))
onUnmounted(() => window.removeEventListener('resize', onWindowResize))
function onResizeEnd(): void {
  if (!resizing.value) return
  resizing.value = false
  workspace.persist()
}
onMounted(() => {
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeEnd)
})
onUnmounted(() => {
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeEnd)
})

const backendVersion = ref('')
// Relations + declared FKs feed cross-table highlighting in the
// workspace — load once at startup (cheap; no table metadata).
const relationsStore = useRelationsStore()
onMounted(() => void relationsStore.loadEdges())
onMounted(async () => {
  try {
    backendVersion.value = (await rpc<{ version: string }>('system.ping')).version
  } catch {
    backendVersion.value = ''
  }
})

// Footer memory readout: the Go process's resident set (desktop only —
// in the web form the server process is remote) plus the JS heap, on a
// slow poll.
interface MemoryStats {
  rss_bytes: number
  heap_bytes: number
}

const backendMemory = ref('')
const jsMemory = ref('')
let memoryTimer: number | undefined

function formatBytes(bytes: number): string {
  if (bytes <= 0) return ''
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB'
  return Math.round(bytes / 1024 ** 2) + ' MB'
}

function readJsHeap(): string {
  const perf = performance as Performance & {
    memory?: { usedJSHeapSize: number }
  }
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
  void pollMemory()
  memoryTimer = window.setInterval(() => void pollMemory(), 5000)
})
onUnmounted(() => window.clearInterval(memoryTimer))

// The app shell owns the context menu: the browser default (back /
// save page as / …) breaks the tool feel, and custom menus (tree, canvas)
// render on top of this. Form fields keep the native menu for
// copy/paste. Listener lives for the app lifetime, like the cursor fix.
onMounted(() => {
  document.addEventListener('contextmenu', (event) => {
    if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
  })
})

// History sentinel: the app is a SPA with one URL, so the mouse back
// button would otherwise leave the app. One pushed state + re-pushing on
// popstate turns "back" into app navigation (previous table tab) and
// swallows it when there is none.
onMounted(() => {
  window.history.pushState({ kingfisher: true }, '')
  window.addEventListener('popstate', () => {
    const backTabId = workspace.backTab()
    if (backTabId) workspace.activateTab(backTabId)
    window.history.pushState({ kingfisher: true }, '')
  })
})

// WebView2 quirk: after hovering the window resize border, the cursor
// stays in resize shape until the hovered element's CSS cursor keyword
// changes. mouseenter from the NC border is unreliable, so alternate
// between two visually-identical keywords on every mousemove — the
// constant value change forces the engine to re-apply the cursor.
// Child elements with explicit cursors (buttons, links) win over body.
let cursorFlip = false
onMounted(() => {
  // A plain browser does not have the quirk — a cursor style write on
  // every mousemove is pure cost there.
  if (!isDesktop()) return
  window.addEventListener('mousemove', () => {
    // Skip while a component holds the cursor (e.g. DataTable column
    // resize sets col-resize via data-cursor-lock).
    if (document.body.dataset.cursorLock) return
    document.body.style.cursor = cursorFlip ? 'default' : 'auto'
    cursorFlip = !cursorFlip
  })
})
</script>

<template>
  <!-- ER card components teleport here: they render inside X6 DOM but
       live in the main app tree (store/i18n context). -->
  <erTeleport v-if="erTeleport" />

  <!-- dev routes: bypass the shell on purpose -->
  <UiCatalog v-if="devRoute === '#/dev/ui' && UiCatalog" class="h-screen bg-background text-foreground" />
  <DesignStudio v-else-if="devRoute === '#/dev/design' && DesignStudio" class="h-screen bg-background text-foreground" />

  <div v-else class="flex h-screen flex-col bg-background text-foreground">
    <!-- workbench body: one sidebar, one resizer, one main — content swaps
         by activity. No app-level top bar: the OS title frame already
         provides one; chrome actions live in the sidebar and footer. -->
    <!-- top menu bar: global actions (placement grammar level 1) -->
    <div class="flex h-7 shrink-0 items-center gap-0.5 border-b border-border bg-background px-1 text-2xs">
      <div v-for="menu in menus" :key="menu.key" class="relative">
        <button
          class="cursor-pointer rounded px-2 py-0.5"
          :class="openMenu?.key === menu.key ? 'bg-accent' : 'hover:bg-foreground/5'"
          @click="onMenuTitleClick(menu.key, $event)"
          @mouseenter="onMenuTitleHover(menu.key, $event)"
          @mousedown.stop
        >
          {{ t(`menu.${menu.key}`) }}
        </button>
      </div>
      <UiPopoverMenu
        :open="openMenu?.key !== undefined && menus.some((m) => m.key === openMenu?.key)"
        :x="openMenu?.x ?? 0"
        :y="openMenu?.y ?? 0"
        @close="openMenu = null"
      >
        <template v-for="menu in menus" :key="menu.key">
          <UiPopoverItem
            v-for="action in openMenu?.key === menu.key ? menu.items : []"
            :key="action.key"
            :class="action.planned ? 'cursor-default text-muted-foreground/60' : ''"
            @click="runMenuAction(action)"
          >
            {{ t(`menu.${menu.key}.${action.key}`) }}
            <span v-if="action.shortcut" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ action.shortcut }}
            </span>
            <span v-else-if="action.planned" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ t('editorMenu.planned') }}
            </span>
          </UiPopoverItem>
        </template>
      </UiPopoverMenu>
      <span class="flex-1" />
      <UiButton variant="ghost" size="sm" :title="t('settings.title')" @click="settingsOpen = true">
        <Settings class="size-3" />
      </UiButton>
    </div>

    <div class="flex min-h-0 flex-1">
      <aside
        class="flex shrink-0 flex-col overflow-hidden bg-background"
        :style="{ width: effectiveSidebarWidth + 'px' }"
      >
        <!-- The navigation tree is shell-owned chrome: it stays mounted in
             every mode and adapts its row affordances (relations mode adds
             canvas checkboxes). -->
        <SchemaTree
          ref="schemaTree"
          :relations-mode="workspace.activeTab?.kind === 'canvas'"
          @open-connections="connectionsOpen = true"
          @open-relations="workspace.openCanvas()"
        />
      </aside>
      <UiResizeHandle direction="col" class="shrink-0" @mousedown="onResizeStart" />
      <!-- content column: the main area; the bottom dock overlays its
           lower edge (between the nav tree and the right dock) -->
      <div class="relative flex min-w-0 flex-1 flex-col">
        <main class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <WorkspaceView />
        </main>
        <UiDock
          edge="bottom"
          :open="workspace.bottomOpen"
          :size="workspace.bottomHeight"
          :title="`${t('workspace.valueTab')}${workspace.previewCell ? ' · ' + workspace.previewCell.column : ''}`"
          :close-title="t('workspace.close')"
          @close="workspace.toggleBottomDock()"
          @resize="workspace.setBottomHeight"
          @resized="workspace.persist()"
        >
          <CellPreview :cell="workspace.previewCell" />
        </UiDock>
      </div>
      <!-- right dock: exists only while summoned; the first view (DDL)
           follows the active table tab -->
      <UiDock
        edge="right"
        :open="workspace.dockOpen"
        :size="workspace.dockWidth"
        :title="`DDL${dockTable ? ' · ' + dockTable.table : ''}`"
        :close-title="t('workspace.close')"
        @close="workspace.toggleDock()"
        @resize="workspace.setDockWidth"
        @resized="workspace.persist()"
      >
        <DdlPanel
          v-if="dockTable"
          :key="dockTable.id"
          :connection-id="dockTable.connectionId"
          :schema="dockTable.schema"
          :table="dockTable.table"
        />
        <p v-else class="p-3 text-2xs text-muted-foreground">{{ t('workspace.dockHint') }}</p>
      </UiDock>
      <!-- tool strip: the docks' summon rail, split like the JetBrains
           grammar — upper half owns right-dock views, lower half owns
           bottom-dock views; panels stay discoverable while collapsed -->
      <div class="flex w-8 shrink-0 flex-col items-center border-l border-border py-1">
        <button
          class="flex size-6 cursor-pointer items-center justify-center rounded"
          :class="
            workspace.dockOpen
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          :title="t('menuItems.view.ddl')"
          @click="workspace.toggleDock()"
        >
          <TableProperties class="size-3.5" />
        </button>
        <span class="flex-1" />
        <button
          class="flex size-6 cursor-pointer items-center justify-center rounded"
          :class="
            workspace.bottomOpen
              ? 'bg-accent text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          :title="t('workspace.valueTab')"
          @click="workspace.toggleBottomDock()"
        >
          <ScanEye class="size-3.5" />
        </button>
      </div>
    </div>

    <ConnectionsDialog v-if="connectionsOpen" @close="closeConnections" />
    <SettingsDialog v-if="settingsOpen" @close="settingsOpen = false" />

    <!-- global planned-feature notice (shells with unimplemented actions) -->
    <Transition name="fade">
      <div
        v-if="plannedNoticeVisible"
        class="pointer-events-none fixed top-10 left-1/2 z-50 -translate-x-1/2 rounded-md border border-border bg-popover px-3 py-1.5 text-2xs text-muted-foreground shadow-2"
      >
        {{ plannedNoticeText }}
      </div>
    </Transition>

    <!-- status bar: version/memory readouts only — no contextual text
         and no action buttons by design; revisit when a real need lands -->
    <footer
      class="flex h-7 shrink-0 items-center justify-end border-t border-border bg-background px-3 font-mono text-2xs text-muted-foreground"
    >
      <span class="flex select-text items-center gap-2">
        <template v-if="isDev">
          <span v-if="backendMemory">Go {{ backendMemory }}</span>
          <span v-if="jsMemory">JS {{ jsMemory }}</span>
        </template>
        <span v-if="backendVersion">v{{ backendVersion }}</span>
      </span>
    </footer>
  </div>
</template>
