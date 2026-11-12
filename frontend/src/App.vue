<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ScanEye, TableProperties } from 'lucide-vue-next'
import TopMenuBar from '@/components/shell/TopMenuBar.vue'
import UiCommandPalette, { type PaletteItem } from '@/components/ui/UiCommandPalette.vue'
import UiDock from '@/components/ui/UiDock.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import ConnectionsDialog from '@/features/connections/ConnectionsDialog.vue'
import SettingsDialog from '@/features/settings/SettingsDialog.vue'
import { erTeleport } from '@/features/relations/erTeleport'
import SchemaTree from '@/features/schema-tree/SchemaTree.vue'
import CellPreview from '@/features/workspace/CellPreview.vue'
import DdlPanel from '@/features/workspace/DdlPanel.vue'
import WorkspaceView from '@/features/workspace/WorkspaceView.vue'
import { useShellBehaviors } from '@/features/shell/useShellBehaviors'
import { paletteCommands, type MenuAction } from '@/lib/commands'
import { plannedNoticeText, plannedNoticeVisible, showPlannedNotice } from '@/lib/plannedNotice'
import { useTheme, useUiScale } from '@/lib/theme'
import { ensureTableIndex, type TableRef } from '@/features/command-palette/useTableIndex'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import { desktopAllowClose, desktopOnCloseRequested, isDesktop } from '@/api/rpc'

const { backendVersion, backendMemory, jsMemory } = useShellBehaviors()

const { t } = useI18n()
const { setMode } = useTheme()
useUiScale() // applies the saved root font-size at startup
const workspace = useWorkspaceStore()

const isDev = import.meta.env.DEV // template expressions cannot host import.meta

/** Dock-side cell edit: hand it to the owning tab through the store
 *  channel (only table tabs are editable hosts). */
function onPreviewEdit(text: string): void {
  const cell = workspace.previewCell
  if (!cell?.tabId) return
  workspace.stagePreviewEdit({ tabId: cell.tabId, row: cell.row, column: cell.column, text })
}


const connectionsOpen = ref(false)
const settingsOpen = ref(false)

// --- menu action dispatch: the shell orchestrates (stores, dialogs);
// the bar itself only reports which entry ran ---
function runMenuAction(action: MenuAction): void {
  if (action.planned) {
    showPlannedNotice()
    return
  }
  if (action.key === 'newQuery') {
    const context = workspace.latestContextTab
    if (context) workspace.openQuery(context.connectionId, context.schema)
    return
  }
  if (action.key === 'commandPalette') {
    paletteOpen.value = true
    return
  }
  if (action.key === 'settings') {
    settingsOpen.value = true
    return
  }
  if (action.key === 'designStudio') {
    location.hash = '#/dev/design'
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

// --- command palette: commands come from the shared registry, table
// entries from the session-cached index; execution rides the same
// dispatch as the menubar (openTable equals a tree double-click). ---
const paletteOpen = ref(false)
const tableIndex = ref<TableRef[]>([])

type PalettePayload = { kind: 'action'; action: MenuAction } | { kind: 'table'; table: TableRef }

const paletteItems = computed<PaletteItem[]>(() => [
  ...paletteCommands().map((entry): PaletteItem => ({
    id: `cmd:${entry.id}`,
    title: t(entry.titleKey),
    label: entry.action.shortcut,
    group: t(entry.groupKey),
    planned: entry.action.planned,
    payload: { kind: 'action', action: entry.action } satisfies PalettePayload,
  })),
  ...tableIndex.value.map(
    (table): PaletteItem => ({
      id: `tbl:${table.connectionId}:${table.schema}.${table.table}`,
      title: `${table.schema}.${table.table}`,
      label: table.connectionName,
      group: t('palette.tables'),
      payload: { kind: 'table', table } satisfies PalettePayload,
    }),
  ),
])

watch(paletteOpen, (open) => {
  if (open) void ensureTableIndex().then((tables) => (tableIndex.value = tables))
})

function onPaletteRun(item: PaletteItem): void {
  const payload = item.payload as PalettePayload
  if (payload.kind === 'action') {
    runMenuAction(payload.action)
    return
  }
  workspace.openTable(payload.table.connectionId, payload.table.schema, payload.table.table)
}

// Double-Shift summons the palette (the Search Everywhere convention);
// any other keypress resets the pairing window so shift-letter typing
// never trips it.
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

// Staged edits and in-flight queries die on reload or window close;
// flip the native confirm while any tab holds work. Mirrors the
// tabAtRisk predicate in WorkspaceView — keep them in sync. The
// desktop shell has its own handshake (below), so it stays out.
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (isDesktop()) return
  const atRisk = Object.values(workspace.tabStatus).some(
    (status) => status.pending > 0 || status.busy,
  )
  if (!atRisk) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload))

// Desktop close handshake: the native X asks (Go hook cancels the
// close); a clean workspace answers immediately, a dirty one defers
// to the quit dialog in WorkspaceView, which answers on its behalf.
let offCloseRequested: (() => void) | undefined
onMounted(() => {
  offCloseRequested = desktopOnCloseRequested(() => {
    const atRisk = Object.values(workspace.tabStatus).some(
      (status) => status.pending > 0 || status.busy,
    )
    if (atRisk) workspace.closeWindowRequested = true
    else void desktopAllowClose()
  })
})
onUnmounted(() => offCloseRequested?.())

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
// Same contract for the dock, minus what the sidebar and the tool
// strip already claim (w-8 = 32px).
const effectiveDockWidth = computed(() =>
  Math.min(
    workspace.dockWidth,
    Math.max(200, viewportWidth.value - effectiveSidebarWidth.value - 32 - MIN_MAIN_WIDTH),
  ),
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

// Relations + declared FKs feed cross-table highlighting in the
// workspace — load once at startup (cheap; no table metadata).
const relationsStore = useRelationsStore()
onMounted(() => void relationsStore.loadEdges())
</script>

<template>
  <!-- ER card components teleport here: they render inside X6 DOM but
       live in the main app tree (store/i18n context). -->
  <erTeleport v-if="erTeleport" />

  <!-- dev routes: bypass the shell on purpose -->
  <UiCatalog v-if="devRoute === '#/dev/ui' && UiCatalog" class="h-screen bg-background text-foreground" />
  <DesignStudio v-else-if="devRoute === '#/dev/design' && DesignStudio" class="h-screen bg-background text-foreground" />

  <div v-else class="flex h-screen flex-col bg-background text-foreground">
    <!-- top menu bar: global actions (placement grammar level 1) -->
    <TopMenuBar @action="runMenuAction" />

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
          <CellPreview
            :cell="workspace.previewCell"
            :edit-locked="!!workspace.tabStatus[workspace.previewCell?.tabId ?? '']?.busy"
            @edit="onPreviewEdit"
          />
        </UiDock>
      </div>
      <!-- right dock: exists only while summoned; the first view (DDL)
           follows the active table tab -->
      <UiDock
        edge="right"
        :open="workspace.dockOpen"
        :size="effectiveDockWidth"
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

    <!-- command palette: Ctrl+K summon, entries from the shell -->
    <UiCommandPalette :open="paletteOpen" :items="paletteItems" @run="onPaletteRun" @close="paletteOpen = false" />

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
