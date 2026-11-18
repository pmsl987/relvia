<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ScanEye, SlidersHorizontal, TableProperties } from 'lucide-vue-next'
import TopMenuBar from '@/components/shell/TopMenuBar.vue'
import UiCommandPalette from '@/components/ui/UiCommandPalette.vue'
import UiDock from '@/components/ui/UiDock.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import ConnectionsDialog from '@/features/connections/ConnectionsDialog.vue'
import ConnectionDialog from '@/features/connections/ConnectionDialog.vue'
import SettingsDialog from '@/features/settings/SettingsDialog.vue'
import { erTeleport } from '@/features/relations/erTeleport'
import SchemaTree from '@/features/schema-tree/SchemaTree.vue'
import CellPreview from '@/features/workspace/CellPreview.vue'
import DdlPanel from '@/features/workspace/DdlPanel.vue'
import TableInfoPanel from '@/features/workspace/TableInfoPanel.vue'
import WorkspaceView from '@/features/workspace/WorkspaceView.vue'
import { useShellBehaviors } from '@/features/shell/useShellBehaviors'
import { useSidebarResize } from '@/features/shell/useSidebarResize'
import { useCommandPalette } from '@/features/shell/useCommandPalette'
import { useCloseGuard } from '@/features/shell/useCloseGuard'
import { type MenuAction } from '@/lib/commands'
import { plannedNoticeText, plannedNoticeVisible, showPlannedNotice } from '@/lib/plannedNotice'
import { useFontPrefs, useTheme, useUiScale } from '@/lib/theme'
import { useWorkspaceStore } from '@/stores/workspace'
import { useRelationsStore } from '@/stores/relations'
import type { ConnConfig } from '@/api/connection'

const { backendVersion, backendMemory, jsMemory } = useShellBehaviors()
const { effectiveSidebarWidth, effectiveDockWidth, effectiveBottomHeight, onResizeStart } =
  useSidebarResize()
useCloseGuard()

const { t } = useI18n()
const { setMode } = useTheme()
useUiScale() // applies the saved root font-size at startup
useFontPrefs() // applies the saved font faces and data step at startup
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

// Connection form as a shell-level modal (single layer everywhere):
// the tree "+", the context menu, and the manager panel all open this
// one instance. null = closed; editing null = creating.
const connectionForm = ref<{ editing: ConnConfig | null } | null>(null)

function openConnectionForm(editing: ConnConfig | null): void {
  connectionsOpen.value = false
  connectionForm.value = { editing }
}

function closeConnectionForm(): void {
  connectionForm.value = null
  schemaTree.value?.reloadConnections()
}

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
  if (action.key === 'newConnection') {
    openConnectionForm(null)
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
  if (action.key === 'inspector') {
    workspace.toggleDock()
    return
  }
  if (action.key === 'relations') {
    workspace.openCanvas()
  }
}

const { paletteOpen, paletteItems, onPaletteRun } = useCommandPalette({ runAction: runMenuAction })

const schemaTree = ref<InstanceType<typeof SchemaTree> | null>(null)

function closeConnections(): void {
  connectionsOpen.value = false
  schemaTree.value?.reloadConnections()
}

// Dev-only route: #/dev/design renders the design studio (the flat
// catalog matrix, per-component docs, and product forms). Async
// component behind a DEV gate keeps it out of production builds.
const DesignStudio = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/design/DesignStudio.vue'))
  : null
// Dev-only route: #/dev/grid renders the cell-interaction probe (a
// real DataTable over mock data with its state mirrored).
const GridProbe = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/dev/GridProbe.vue'))
  : null
// Dev-only overlay: the hierarchy calibration dial (footer wrench).
const HierarchyCalib = import.meta.env.DEV
  ? defineAsyncComponent(() => import('@/features/dev/HierarchyCalib.vue'))
  : null
const calibOpen = ref(false)
const devRoute = ref(import.meta.env.DEV ? location.hash : '')
const onHashChange = () => (devRoute.value = location.hash)
onMounted(() => window.addEventListener('hashchange', onHashChange))
onUnmounted(() => window.removeEventListener('hashchange', onHashChange))

// The right dock inspects one captured object: table-tab switches move
// it (the store's follow hook), other summon paths pin their own.
const dockContext = computed(() => workspace.dockContext)
const dockViews = ['ddl', 'info'] as const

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
  <DesignStudio v-if="devRoute === '#/dev/design' && DesignStudio" class="h-screen bg-background text-foreground" />
  <GridProbe v-else-if="devRoute === '#/dev/grid' && GridProbe" class="h-screen bg-background text-foreground" />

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
          @create-connection="openConnectionForm(null)"
          @edit-connection="openConnectionForm"
          @open-connections="connectionsOpen = true"
          @open-relations="workspace.openCanvas()"
          @inspect-table="workspace.openDock"
        />
      </aside>
      <UiResizeHandle direction="col" class="shrink-0" @mousedown="onResizeStart" />
      <!-- content column: the main area; the bottom dock overlays its
           lower edge (between the nav tree and the right dock). The
           sheet shadow casts on the sidebar — content floats above
           chrome -->
      <div class="relative flex min-w-0 flex-1 flex-col shadow-sheet">
        <main class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <WorkspaceView
            @reveal-table="
              (payload) => schemaTree?.revealTable(payload.connectionId, payload.schema, payload.table)
            "
          />
        </main>
        <UiDock
          edge="bottom"
          :open="workspace.bottomOpen"
          :size="effectiveBottomHeight"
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
      <!-- right dock: the object inspector — DDL / table-info sub-views
           over one captured context -->
      <UiDock
        edge="right"
        :open="workspace.dockOpen"
        :size="effectiveDockWidth"
        :title="dockContext ? `${dockContext.schema}.${dockContext.table}` : t('menuItems.view.inspector')"
        :close-title="t('workspace.close')"
        @close="workspace.toggleDock()"
        @resize="workspace.setDockWidth"
        @resized="workspace.persist()"
      >
        <div
          v-if="dockContext"
          :key="`${dockContext.connectionId}:${dockContext.schema}.${dockContext.table}`"
          class="flex min-h-0 flex-1 flex-col"
        >
          <div class="flex h-7 shrink-0 items-center gap-1 border-b border-border px-1">
            <button
              v-for="view in dockViews"
              :key="view"
              class="flex h-5 cursor-pointer items-center rounded px-2 text-2xs"
              :class="
                workspace.dockView === view
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
              "
              @click="workspace.setDockView(view)"
            >
              {{ view === 'ddl' ? 'DDL' : t('workspace.infoTab') }}
            </button>
          </div>
          <!-- v-show, not v-if: switching sub-views keeps both panels'
               loaded state; the key above already refetches on context
               change -->
          <DdlPanel
            v-show="workspace.dockView === 'ddl'"
            :connection-id="dockContext.connectionId"
            :schema="dockContext.schema"
            :table="dockContext.table"
          />
          <TableInfoPanel
            v-show="workspace.dockView === 'info'"
            :connection-id="dockContext.connectionId"
            :schema="dockContext.schema"
            :table="dockContext.table"
          />
        </div>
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
          :title="t('menuItems.view.inspector')"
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

    <ConnectionsDialog
      v-if="connectionsOpen"
      @create="openConnectionForm(null)"
      @edit="openConnectionForm"
      @close="closeConnections"
    />
    <ConnectionDialog
      v-if="connectionForm"
      :editing="connectionForm.editing"
      @close="connectionForm = null"
      @saved="closeConnectionForm"
    />
    <SettingsDialog v-if="settingsOpen" @close="settingsOpen = false" />

    <!-- command palette: Ctrl+K summon, entries from the shell -->
    <UiCommandPalette :open="paletteOpen" :items="paletteItems" @run="onPaletteRun" @close="paletteOpen = false" />

    <!-- dev-only overlay: the hierarchy calibration dial -->
    <HierarchyCalib v-if="HierarchyCalib && calibOpen" />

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
        <UiIconButton
          v-if="isDev"
          :icon="SlidersHorizontal"
          title="Dev: hierarchy calibration"
          @click="calibOpen = !calibOpen"
        />
        <template v-if="isDev">
          <span v-if="backendMemory">Go {{ backendMemory }}</span>
          <span v-if="jsMemory">JS {{ jsMemory }}</span>
        </template>
        <span v-if="backendVersion">v{{ backendVersion }}</span>
      </span>
    </footer>
  </div>
</template>
