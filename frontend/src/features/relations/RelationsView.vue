<script setup lang="ts">
/**
 * Relations config: the ER canvas with the connect-gesture hint bar
 * (center) and the relations list (right). Authoring happens on the
 * canvas. Includes a stress-test mode (30 tables × 50 columns).
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowLeft,
  Loader2,
  GitBranch,
  Pencil,
  Trash2,
} from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useRelationsStore } from '@/stores/relations'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { onErConnect, onErUpdate, useErAuthoring, type AuthoringTarget } from './erAuthoring'
import ErCanvas from './ErCanvas.vue'
import { generateStressData } from './erStress'
import { listConnections } from '@/features/connections/connection'
import { listRelations, saveRelation, deleteRelation, loadSchemas, loadTablesWithColumns, loadLayout, saveLayout } from './relationApi'
import {
  RELATION_TYPES,
  relationTypeOf,
  sideCardinality,
  type MetaTable,
  type Relation,
} from './relationTypes'
import { erColumnRelations } from './erNodeData'

const emit = defineEmits<{ back: [] }>()

const { t } = useI18n()

const relationsStore = useRelationsStore()

// Real table metadata loaded from the connection.
const allTables = ref<MetaTable[]>([])
const schemas = ref<string[]>([])
const connectionName = ref('')
const metadataLoading = ref(true)
const stressMode = ref(false)

const relations = ref<Relation[]>([])

// ER canvas layout: loaded once, saved debounced on drag.
const savedPositions = ref<Record<string, { x: number; y: number }> | null>(null)
let layoutSaveTimer = 0

async function loadSavedLayout(): Promise<void> {
  if (!currentConnectionId.value || !relationsStore.selectedSchema) return
  savedPositions.value = await loadLayout(
    currentConnectionId.value,
    relationsStore.selectedSchema,
  )
}

function onPositionsChanged(positions: Record<string, { x: number; y: number }>): void {
  clearTimeout(layoutSaveTimer)
  layoutSaveTimer = window.setTimeout(() => {
    if (currentConnectionId.value) {
      void saveLayout(currentConnectionId.value, relationsStore.selectedSchema, positions)
    }
  }, 500)
}

const saveError = ref('')

const draft = ref<Relation | null>(null)

const schemaTables = computed(() =>
  allTables.value.filter((table) => table.schema === relationsStore.selectedSchema),
)

const shownTables = computed(() =>
  schemaTables.value.filter((table) => relationsStore.shownTableNames.includes(table.name)),
)

const tableByName = computed(() => new Map(schemaTables.value.map((table) => [table.name, table])))

const schemaRelations = computed(() =>
  relations.value.filter((relation) => relation.from_schema === relationsStore.selectedSchema),
)

// Sync the per-column relation index backing the persistent quick-edit.
watch(
  schemaRelations,
  (list) => {
    for (const key of Object.keys(erColumnRelations)) delete erColumnRelations[key]
    for (const relation of list) {
      ;(erColumnRelations[`${relation.from_table}.${relation.from_column}`] ??= []).push({
        relationId: relation.id,
        otherTable: relation.to_table,
        otherColumn: relation.to_column,
        side: 'from',
        myCard: sideCardinality(relation.type, 'from'),
      })
      ;(erColumnRelations[`${relation.to_table}.${relation.to_column}`] ??= []).push({
        relationId: relation.id,
        otherTable: relation.from_table,
        otherColumn: relation.from_column,
        side: 'to',
        myCard: sideCardinality(relation.type, 'to'),
      })
    }
  },
  { immediate: true, deep: true },
)

const shownDeclaredFks = computed(() => {
  // Declared FKs wired in M1.7b (relation.lookup); empty for now.
  return [] as { from_table: string; from_column: string; to_table: string; to_column: string }[]
})

const fkColumnsByTable = computed(() => {
  const map: Record<string, string[]> = {}
  const note = (table: string, column: string) => {
    ;(map[table] ??= []).push(column)
  }
  for (const edge of shownDeclaredFks.value) note(edge.from_table, edge.from_column)
  for (const relation of schemaRelations.value) {
    note(relation.from_table, relation.from_column)
    note(relation.to_table, relation.to_column)
  }
  return map
})

function isStale(relation: Relation): boolean {
  return !tableByName.value.has(relation.to_table)
}

/** Localize a coded RPC error, fall back to the raw message. */
function rpcFailureMessage(error: unknown): string {
  return error instanceof RpcError
    ? rpcErrorMessage(error)
    : error instanceof Error
      ? error.message
      : String(error)
}

async function connectColumns(
  from: AuthoringTarget,
  fromCard: '1' | 'N',
  to: AuthoringTarget,
): Promise<void> {
  const duplicate = schemaRelations.value.some((relation) => {
    const pair = [
      `${relation.from_table}.${relation.from_column}`,
      `${relation.to_table}.${relation.to_column}`,
    ].sort()
    const next = [`${from.table}.${from.column}`, `${to.table}.${to.column}`].sort()
    return pair[0] === next[0] && pair[1] === next[1]
  })
  if (duplicate) {
    saveError.value = t('relations.duplicate')
    return
  }
  if (from.table === to.table) {
    saveError.value = t('relations.selfRefNotSupported')
    return
  }
  const relation: Relation = {
    id: crypto.randomUUID(),
    connection_id: currentConnectionId.value,
    from_schema: relationsStore.selectedSchema,
    from_table: from.table,
    from_column: from.column,
    to_schema: relationsStore.selectedSchema,
    to_table: to.table,
    to_column: to.column,
    type: relationTypeOf(fromCard, '1'),
    name: '',
    note: '',
  }
  try {
    const saved = await saveRelation(relation)
    relations.value.push(saved)
  } catch (error) {
    console.error('[relation] save failed:', error)
    saveError.value = rpcFailureMessage(error)
  }
}

onErConnect((from, fromCard, to) => void connectColumns(from, fromCard, to))

// Quick-edit: flip one side of an existing relation; the other side keeps
// its current value, the type is re-derived from both. A failed save rolls
// the optimistic flip back.
onErUpdate(async (relationId, side, card) => {
  const existing = relations.value.find((relation) => relation.id === relationId)
  if (!existing) return
  const previousType = existing.type
  const fromCard = side === 'from' ? card : sideCardinality(existing.type, 'from')
  const toCard = side === 'to' ? card : sideCardinality(existing.type, 'to')
  existing.type = relationTypeOf(fromCard, toCard)
  try {
    await saveRelation(existing)
  } catch (error) {
    existing.type = previousType
    saveError.value = rpcFailureMessage(error)
    console.error('[relation] cardinality update failed:', error)
  }
})

const { source: authoringSource, cancel } = useErAuthoring()
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') cancel()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))

// The current connection whose relations we're editing (v1: first saved).
const currentConnectionId = ref('')

async function loadRelations(): Promise<void> {
  if (!currentConnectionId.value) return
  try {
    relations.value = await listRelations(currentConnectionId.value)
  } catch (error) {
    console.error('[relation] list failed:', error)
  }
}

/** Load schemas + tables for a schema, then relations. */
async function loadMetadata(): Promise<void> {
  if (!currentConnectionId.value) return
  metadataLoading.value = true
  try {
    schemas.value = await loadSchemas(currentConnectionId.value)
    relationsStore.schemas = schemas.value
    if (schemas.value.length > 0) {
      if (!schemas.value.includes(relationsStore.selectedSchema)) {
        relationsStore.selectedSchema = schemas.value[0]
      }
      allTables.value = await loadTablesWithColumns(
        currentConnectionId.value,
        relationsStore.selectedSchema,
      )
      // Sync metadata to the store for the shell sidebar (SourceTree).
      relationsStore.tables = allTables.value
      relationsStore.schemas = schemas.value
      relationsStore.connectionName = connectionName.value
      relationsStore.metadataLoading = false
      // Show first 4 tables by default.
      if (relationsStore.shownTableNames.length === 0) {
        relationsStore.shownTableNames = allTables.value
          .slice(0, 4)
          .map((table) => table.name)
      }
    }
    await loadSavedLayout()
    await loadRelations()
  } catch (error) {
    console.error('[relation] metadata load failed:', error)
  } finally {
    metadataLoading.value = false
  }
}

// Reload tables when the schema changes.
watch(
  () => relationsStore.selectedSchema,
  () => {
    if (!stressMode.value && currentConnectionId.value) {
      void loadMetadata()
    }
  },
)

// Load the first saved connection's metadata + relations on mount.
onMounted(async () => {
  try {
    const connections = await listConnections()
    if (connections.length > 0) {
      currentConnectionId.value = connections[0].id
      connectionName.value = connections[0].name
      await loadMetadata()
    }
  } catch {
    // No connections yet — empty canvas is the correct state.
  }
})

function beginEdit(relation: Relation): void {
  draft.value = { ...relation }
}

async function saveDraft(): Promise<void> {
  if (!draft.value) return
  const existing = relations.value.find((relation) => relation.id === draft.value!.id)
  if (existing) {
    existing.type = draft.value.type
    existing.name = draft.value.name
    try {
      await saveRelation(existing)
    } catch (error) {
      console.error('[relation] update failed:', error)
    }
  }
  draft.value = null
}

async function removeRelation(id: string): Promise<void> {
  try {
    await deleteRelation(id)
  } catch (error) {
    console.error('[relation] delete failed:', error)
    saveError.value = rpcFailureMessage(error)
    await loadRelations()
    return
  }
  relations.value = relations.value.filter((relation) => relation.id !== id)
}

const confirmingClear = ref(false)

/** Delete every relation of the current schema (confirmed by dialog). */
async function clearRelations(): Promise<void> {
  confirmingClear.value = false
  if (schemaRelations.value.length === 0) return
  try {
    await Promise.all(schemaRelations.value.map((relation) => deleteRelation(relation.id)))
  } catch (error) {
    console.error('[relation] clear failed:', error)
  }
  // Reload from the server so partial failures stay visible instead of
  // silently desyncing the local list.
  await loadRelations()
}

function runStressTest(): void {
  const started = performance.now()
  const data = generateStressData(30, 50, 50)
  const generatedAt = performance.now()

  stressMode.value = true
  allTables.value = data.tables
  relations.value = data.relations
  relationsStore.selectedSchema = 'stress'
  relationsStore.shownTableNames = data.tables.map((table) => table.name)

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const renderedAt = performance.now()
      console.table({
        'generate (ms)': Math.round(generatedAt - started),
        'render (ms)': Math.round(renderedAt - generatedAt),
        'total (ms)': Math.round(renderedAt - started),
        tables: data.tables.length,
        columns: data.tables.reduce((sum, t) => sum + t.columns.length, 0),
        relations: data.relations.length,
        fk_groups: Object.keys(data.declaredFks).length,
      })
    })
  })
}

function resetStress(): void {
  stressMode.value = false
  void loadMetadata()
}
</script>

<template>
  <div class="flex h-full w-full min-h-0 text-sm">
    <!-- center: canvas -->
    <section class="flex min-w-0 flex-1 flex-col bg-background">
      <div class="flex h-7 shrink-0 items-center gap-2 border-b border-border px-2 text-[10px] text-muted-foreground">
        <UiButton variant="ghost" size="sm" class="text-muted-foreground" @click="emit('back')">
          <ArrowLeft class="size-3" />
          {{ t('relations.back') }}
        </UiButton>
        <span class="text-muted-foreground/40">|</span>
        <span v-if="!authoringSource">{{ t('relations.hint') }}</span>
        <span v-else class="text-primary">
          {{ authoringSource.table }}.{{ authoringSource.column }} → ?
        </span>
        <div class="ml-auto flex items-center gap-2">
          <UiButton v-if="!stressMode" variant="default" size="sm" title="100 tables × 50 cols × 300 relations" @click="runStressTest">
            ⚡ Stress
          </UiButton>
          <UiButton v-else variant="danger" size="sm" @click="resetStress">Reset</UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            @click="confirmingClear = true"
          >
            {{ t('relations.clear') }}
          </UiButton>
        </div>
      </div>

      <p v-if="saveError" class="px-3 py-1 text-xs text-error">{{ saveError }}</p>

      <div class="relative min-h-0 flex-1">
        <div v-if="metadataLoading" class="absolute inset-0 z-30 flex items-center justify-center bg-background">
          <div class="flex flex-col items-center gap-2">
            <Loader2 class="size-5 animate-spin text-muted-foreground" />
            <span class="text-xs text-muted-foreground">{{ t('relations.loading') }}</span>
          </div>
        </div>
        <ErCanvas
          :tables="shownTables"
          :relations="schemaRelations"
          :declared-fks="{}"
          :fk-columns-by-table="fkColumnsByTable"
          :saved-positions="savedPositions"
          @positions-changed="onPositionsChanged"
          @connect="
            connectColumns(
              { table: $event.from_table, column: $event.from_column },
              '1',
              { table: $event.to_table, column: $event.to_column },
            )
          "
        />
      </div>
    </section>

    <!-- right: relations list -->
    <aside class="flex w-64 shrink-0 flex-col border-l border-border bg-card">
      <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
        <span class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {{ t('relations.list') }} ({{ schemaRelations.length }})
        </span>
        <button
          class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-error"
          :title="t('relations.clear')"
          @click="confirmingClear = true"
        >
          <Trash2 class="size-3" />
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-auto p-1.5">
        <div
          v-for="relation in schemaRelations"
          :key="relation.id"
          class="mb-1 flex items-center gap-1.5 rounded-md border px-1.5 py-1 font-mono text-xs"
          :class="isStale(relation) ? 'border-dashed border-border bg-muted/30 opacity-60' : 'border-border bg-background'"
        >
          <span class="truncate">
            {{ relation.from_table }}.{{ relation.from_column }} →
            {{ relation.to_table }}.{{ relation.to_column }}
          </span>
          <span class="shrink-0 rounded bg-primary/10 px-1 text-[9px] text-primary">{{ relation.type }}</span>
          <span v-if="isStale(relation)" class="shrink-0 rounded bg-error/10 px-1 text-[9px] text-error">
            {{ t('relations.stale') }}
          </span>
          <span class="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              :title="t('relations.edit')"
              @click="beginEdit(relation)"
            >
              <Pencil class="size-3" />
            </button>
            <button
              class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-error/10 hover:text-error"
              :title="t('relations.remove')"
              @click="removeRelation(relation.id)"
            >
              <Trash2 class="size-3" />
            </button>
          </span>
        </div>

        <div
          v-for="fk in shownDeclaredFks"
          :key="fk.from_table + fk.from_column + fk.to_table"
          class="mb-1 flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-1.5 py-1 font-mono text-xs text-muted-foreground"
        >
          <GitBranch class="size-3 shrink-0" />
          <span class="truncate">
            {{ fk.from_table }}.{{ fk.from_column }} → {{ fk.to_table }}.{{ fk.to_column }}
          </span>
          <span class="shrink-0 rounded bg-info/15 px-1 text-[9px] text-info">FK</span>
        </div>
      </div>
    </aside>

    <UiDialog v-if="confirmingClear" :title="t('relations.clearConfirmTitle')" @close="confirmingClear = false">
      <div class="space-y-3">
        <p class="text-xs">{{ t('relations.clearConfirmBody', { count: schemaRelations.length }) }}</p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="confirmingClear = false">{{ t('relations.cancel') }}</UiButton>
          <UiButton variant="danger" @click="clearRelations">{{ t('relations.clear') }}</UiButton>
        </div>
      </div>
    </UiDialog>

    <UiDialog v-if="draft" :title="t('relations.editTitle')" @close="draft = null">
      <div class="space-y-3">
        <p class="font-mono text-xs text-muted-foreground">
          {{ draft.from_table }}.{{ draft.from_column }} → {{ draft.to_table }}.{{ draft.to_column }}
        </p>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('relations.type') }}</span>
          <UiSelect v-model="draft.type" :options="RELATION_TYPES.map((type) => ({ value: type, label: type }))" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('relations.name') }}</span>
          <UiInput v-model="draft.name" />
        </label>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="draft = null">{{ t('relations.cancel') }}</UiButton>
          <UiButton variant="primary" @click="saveDraft">{{ t('relations.save') }}</UiButton>
        </div>
      </div>
    </UiDialog>
  </div>
</template>
