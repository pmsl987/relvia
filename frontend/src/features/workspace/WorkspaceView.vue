<script setup lang="ts">
/**
 * The main workspace: tab strip over pane content. v1 renders one pane;
 * the pane-tree layout (D14) grows from here.
 */
import { useI18n } from 'vue-i18n'
import { X } from 'lucide-vue-next'
import TableTab from './TableTab.vue'
import { useWorkspaceStore } from '@/stores/workspace'

const { t } = useI18n()
const workspace = useWorkspaceStore()
</script>

<template>
  <div class="flex h-full w-full min-h-0 min-w-0 flex-col">
    <!-- tab strip -->
    <div
      v-if="workspace.tabs.length > 0"
      class="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-muted/40 px-1"
    >
      <button
        v-for="tab in workspace.tabs"
        :key="tab.id"
        class="group flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-[11px]"
        :class="
          tab.id === workspace.activeTabId
            ? 'border-border bg-card text-foreground'
            : 'border-transparent text-muted-foreground hover:bg-accent/50'
        "
        @click="workspace.activeTabId = tab.id"
      >
        {{ tab.schema }}.{{ tab.table }}
        <span
          class="rounded p-0.5 opacity-0 hover:bg-accent group-hover:opacity-100"
          @click.stop="workspace.closeTab(tab.id)"
        >
          <X class="size-2.5" />
        </span>
      </button>
    </div>

    <!-- pane content (single pane v1). KeepAlive caches each tab's state
         (result, filters, widths, scroll) — switching is instant; fresh
         data comes from the tab's explicit refresh action. -->
    <div class="flex min-h-0 min-w-0 flex-1">
      <KeepAlive :max="10">
        <TableTab v-if="workspace.activeTab" :tab="workspace.activeTab" :key="workspace.activeTab.id" />
      </KeepAlive>
      <div v-if="!workspace.activeTab" class="flex flex-1 items-center justify-center">
        <p class="text-sm text-muted-foreground">{{ t('workspace.empty') }}</p>
      </div>
    </div>
  </div>
</template>
