<script setup lang="ts">
/**
 * The zero-tab workspace: a quiet start panel instead of a dead end.
 * One primary action on top (new query — the most frequent gesture;
 * first run demotes it to "new connection"), then the resume lists —
 * history queries and recent tables appear only where they have
 * content — and secondary actions as a quiet footer row. The blank
 * itself is a gesture surface: double-click opens a query, with a
 * faint hint line for discoverability.
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, SquareCode } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import { listConnections, type ConnConfig } from '@/api/connection'
import { useWorkspaceStore } from '@/stores/workspace'

const emit = defineEmits<{
  'create-connection': []
  'open-palette': []
}>()

const { t } = useI18n()
const workspace = useWorkspaceStore()

// Connection names for the meta labels, plus the first-run branch.
const connections = ref<ConnConfig[]>([])
onMounted(async () => {
  connections.value = await listConnections().catch(() => [] as ConnConfig[])
})

const hasConnections = computed(() => connections.value.length > 0)
const history = computed(() => workspace.queryHistory.slice(0, 6))
const recentTables = computed(() => workspace.recentTables)

function connectionName(connectionId: string): string {
  return connections.value.find((entry) => entry.id === connectionId)?.name ?? connectionId
}

/** HH:mm — the list reads "recent"; a date part would be noise. */
function timeOf(at: number): string {
  const date = new Date(at)
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** One line per statement: newlines become spaces so rows keep height. */
function oneLine(sql: string): string {
  return sql.replaceAll('\n', ' ')
}

function openHistoryEntry(index: number): void {
  const entry = workspace.queryHistory[index]
  if (entry) workspace.openQuery(entry.connectionId, entry.schema, entry.sql)
}

function openRecentTable(index: number): void {
  const entry = workspace.recentTables[index]
  if (entry) workspace.openTable(entry.connectionId, entry.schema, entry.table)
}

/** Double-click on the blank opens a query — same guard as the strip
 *  (clicks on controls are not the gesture). */
function onBlankDblclick(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('button')) return
  void workspace.newQuery()
}
</script>

<template>
  <div
    class="flex flex-1 items-center justify-center overflow-auto bg-card p-6"
    @dblclick="onBlankDblclick"
  >
    <div class="flex w-full max-w-xl flex-col gap-6">
      <!-- the quiet anchor: icon, a heading with actual weight, and a
           one-line greeting — the welcome-page typographic rhythm
           (big quiet title, muted subtitle) without its marketing -->
      <div class="space-y-2">
        <SquareCode class="size-6 text-muted-foreground/40" />
        <h2 class="text-sm font-medium text-foreground">{{ t('workspace.emptyTitle') }}</h2>
        <p class="text-3xs text-muted-foreground">{{ t('workspace.emptySubtitle') }}</p>
        <!-- the one primary action: new query, or first run's new connection -->
        <UiButton
          variant="primary"
          size="md"
          class="w-fit"
          @click="hasConnections ? workspace.newQuery() : emit('create-connection')"
        >
          <Plus class="size-3.5" />
          <span>{{ hasConnections ? t('workspace.newQuery') : t('connections.new') }}</span>
          <span v-if="hasConnections" class="text-3xs opacity-60">Ctrl+T</span>
        </UiButton>
        <p v-if="!hasConnections" class="text-3xs text-muted-foreground/60">
          {{ t('workspace.firstRunHint') }}
        </p>
      </div>

      <section v-if="history.length" class="space-y-1.5">
        <h3 class="text-3xs font-medium text-muted-foreground">
          {{ t('workspace.historySection') }}
        </h3>
        <!-- the carded block: rows live on a surface, not on the page -->
        <div class="rounded-md border border-border bg-card p-2">
          <button
            v-for="(entry, index) in history"
            :key="entry.at + index"
            class="flex w-full cursor-pointer items-baseline gap-2 rounded px-2 py-1 text-left hover:bg-foreground/5"
            :title="entry.sql"
            @click="openHistoryEntry(index)"
          >
            <span class="min-w-0 flex-1 truncate font-mono text-2xs">
              {{ oneLine(entry.sql) }}
            </span>
            <span class="shrink-0 text-3xs text-muted-foreground">
              {{ connectionName(entry.connectionId) }} · {{ timeOf(entry.at) }}
            </span>
          </button>
        </div>
      </section>

      <section v-if="recentTables.length" class="space-y-1.5">
        <h3 class="text-3xs font-medium text-muted-foreground">
          {{ t('workspace.recentSection') }}
        </h3>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="(entry, index) in recentTables"
            :key="`${entry.connectionId}:${entry.schema}.${entry.table}`"
            class="cursor-pointer rounded-md border border-border bg-card px-2 py-1 font-mono text-2xs hover:border-muted-foreground/40"
            :title="connectionName(entry.connectionId)"
            @click="openRecentTable(index)"
          >
            {{ entry.schema }}.{{ entry.table }}
          </button>
        </div>
      </section>

      <!-- secondary actions: daily, but not the primary gesture -->
      <div v-if="hasConnections" class="flex gap-2">
        <UiButton variant="default" size="sm" @click="emit('create-connection')">
          {{ t('connections.new') }}
        </UiButton>
        <UiButton variant="default" size="sm" @click="emit('open-palette')">
          {{ t('menuItems.tools.commandPalette') }}
        </UiButton>
      </div>

      <p v-if="hasConnections" class="text-3xs text-muted-foreground/60">
        {{ t('workspace.emptyHint') }}
      </p>
    </div>
  </div>
</template>
