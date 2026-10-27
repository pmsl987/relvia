<script setup lang="ts">
/**
 * Relations config: the global ER canvas with the connect-gesture hint
 * bar (center) and the relations list (right). Cards can come from any
 * connection — relations cross schemas and instances. Authoring happens
 * on the canvas; this view owns API calls and error surfaces.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowLeft,
  Loader2,
  Maximize,
  Pencil,
  RotateCw,
  Trash2,
  Undo2,
} from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import { useRelationsStore } from '@/stores/relations'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import { onErConnect, onErUpdate, useErAuthoring, type AuthoringTarget } from './erAuthoring'
import ErCanvas from './ErCanvas.vue'
import ErCardinalityToggle from './ErCardinalityToggle.vue'
import { saveRelation, deleteRelation, loadLayout, saveLayout } from './relationApi'
import {
  deriveType,
  relationEndpoints,
  tableRefKey,
  type Relation,
  type TableRef,
} from './relationTypes'
/** Card derivations live in erNodeData (store-backed, no manual sync). */

const emit = defineEmits<{ back: [] }>()

const { t } = useI18n()

const relationsStore = useRelationsStore()

// ER canvas layout: global, loaded once, saved debounced on drag.
const savedPositions = ref<Record<string, { x: number; y: number }> | null>(null)
let layoutSaveTimer = 0

async function loadSavedLayout(): Promise<void> {
  savedPositions.value = await loadLayout()
}

function onPositionsChanged(positions: Record<string, { x: number; y: number }>): void {
  clearTimeout(layoutSaveTimer)
  layoutSaveTimer = window.setTimeout(() => {
    void saveLayout(positions)
  }, 500)
}

const saveError = ref('')

const draft = ref<Relation | null>(null)

const allRelations = computed(() => relationsStore.relations)

/** A relation is stale only when an endpoint table is genuinely gone —
 *  tables that merely failed to load (connection down) don't count. */
function isStale(relation: Relation): boolean {
  const tables = relationsStore.tableByKey
  const failed = new Set(relationsStore.failedKeys)
  return relationEndpoints(relation).some(
    (endpoint) => !tables.has(tableRefKey(endpoint)) && !failed.has(tableRefKey(endpoint)),
  )
}

/** Localize a coded RPC error, fall back to the raw message. */
function rpcFailureMessage(error: unknown): string {
  return error instanceof RpcError
    ? rpcErrorMessage(error)
    : error instanceof Error
      ? error.message
      : String(error)
}

function endpointPairOf(a: AuthoringTarget, b: AuthoringTarget): [string, string] {
  const pair = [
    `${a.connectionId}.${a.schema}.${a.table}.${a.column}`,
    `${b.connectionId}.${b.schema}.${b.table}.${b.column}`,
  ].sort()
  return [pair[0], pair[1]]
}

function isSelfReference(a: AuthoringTarget, b: AuthoringTarget): boolean {
  return a.connectionId === b.connectionId && a.schema === b.schema && a.table === b.table
}

async function connectColumns(
  from: AuthoringTarget,
  fromCard: '1' | 'N',
  to: AuthoringTarget,
): Promise<void> {
  const nextPair = endpointPairOf(from, to)
  const duplicate = allRelations.value.some((relation) => {
    const [fromEnd, toEnd] = relationEndpoints(relation)
    const pair = endpointPairOf(
      { ...fromEnd, column: relation.from_column },
      { ...toEnd, column: relation.to_column },
    )
    return pair[0] === nextPair[0] && pair[1] === nextPair[1]
  })
  if (duplicate) {
    saveError.value = t('relations.duplicate')
    return
  }
  if (isSelfReference(from, to)) {
    saveError.value = t('relations.selfRefNotSupported')
    return
  }
  const relation: Relation = {
    id: crypto.randomUUID(),
    from_connection_id: from.connectionId,
    from_schema: from.schema,
    from_table: from.table,
    from_column: from.column,
    from_card: fromCard,
    to_connection_id: to.connectionId,
    to_schema: to.schema,
    to_table: to.table,
    to_column: to.column,
    to_card: '1',
    type: deriveType(fromCard, '1'),
    name: '',
    note: '',
  }
  try {
    const saved = await saveRelation(relation)
    relationsStore.upsertRelation(saved)
    await relationsStore.ensureTables([from, to])
  } catch (error) {
    console.error('[relation] save failed:', error)
    saveError.value = rpcFailureMessage(error)
  }
}

onErConnect((from, fromCard, to) => void connectColumns(from, fromCard, to))

// Quick-edit: flip one endpoint's card; the other keeps its value, the
// type is re-derived server-side. A failed save rolls the flip back.
onErUpdate(async (relationId, side, card) => {
  const existing = relationsStore.relations.find((relation) => relation.id === relationId)
  if (!existing) return
  const previousCard = side === 'from' ? existing.from_card : existing.to_card
  const previousType = existing.type
  if (side === 'from') existing.from_card = card
  else existing.to_card = card
  existing.type = deriveType(existing.from_card, existing.to_card)
  try {
    const saved = await saveRelation(existing)
    relationsStore.upsertRelation(saved)
  } catch (error) {
    if (side === 'from') existing.from_card = previousCard
    else existing.to_card = previousCard
    existing.type = previousType
    saveError.value = rpcFailureMessage(error)
    console.error('[relation] cardinality update failed:', error)
  }
})

const { source: authoringSource, cancel } = useErAuthoring()

const erCanvas = ref<InstanceType<typeof ErCanvas> | null>(null)

/** Tables arriving via drag-drop or relation-driven expansion — after
 *  the (async) metadata load lands, frame the grown graph. */
async function addTables(refs: TableRef[]): Promise<void> {
  await relationsStore.addTables(refs)
  requestAnimationFrame(() => erCanvas.value?.zoomToFit())
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') cancel()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))

/** The relations view is a cached snapshot — reload is the explicit
 *  refresh entry (everything + layout in one go). */
async function reload(): Promise<void> {
  await Promise.all([relationsStore.loadAll(), loadSavedLayout()])
}

onMounted(reload)

function beginEdit(relation: Relation): void {
  draft.value = { ...relation }
}

function setDraftCard(side: 'from' | 'to', card: '1' | 'N'): void {
  if (!draft.value) return
  if (side === 'from') draft.value.from_card = card
  else draft.value.to_card = card
}

async function saveDraft(): Promise<void> {
  if (!draft.value) return
  const existing = relationsStore.relations.find((relation) => relation.id === draft.value!.id)
  if (existing) {
    const previous = {
      from_card: existing.from_card,
      to_card: existing.to_card,
      name: existing.name,
      type: existing.type,
    }
    existing.from_card = draft.value.from_card
    existing.to_card = draft.value.to_card
    existing.name = draft.value.name
    existing.type = deriveType(existing.from_card, existing.to_card)
    try {
      const saved = await saveRelation(existing)
      relationsStore.upsertRelation(saved)
    } catch (error) {
      Object.assign(existing, previous)
      console.error('[relation] update failed:', error)
      saveError.value = rpcFailureMessage(error)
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
    await relationsStore.loadRelations()
    return
  }
  relationsStore.removeRelation(id)
}

const confirmingClear = ref(false)

/** Delete every relation (confirmed by dialog). */
async function clearRelations(): Promise<void> {
  confirmingClear.value = false
  if (allRelations.value.length === 0) return
  try {
    await Promise.all(allRelations.value.map((relation) => deleteRelation(relation.id)))
  } catch (error) {
    console.error('[relation] clear failed:', error)
  }
  // Reload from the server so partial failures stay visible instead of
  // silently desyncing the local list.
  await relationsStore.loadRelations()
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
          {{ authoringSource.schema }}.{{ authoringSource.table }}.{{ authoringSource.column }} → ?
        </span>
        <div class="ml-auto flex items-center gap-2">
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('relations.fit')"
            @click="erCanvas?.zoomToFit()"
          >
            <Maximize class="size-3" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('workspace.refresh')"
            @click="reload"
          >
            <RotateCw class="size-3" :class="relationsStore.loading ? 'animate-spin' : ''" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            :title="t('relations.resetView')"
            @click="relationsStore.resetShown"
          >
            <Undo2 class="size-3" />
          </UiButton>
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
      <p v-else-if="relationsStore.loadError" class="px-3 py-1 text-xs text-error">
        {{ t('relations.loadFailed') }}
      </p>
      <p v-else-if="relationsStore.failedKeys.length > 0" class="px-3 py-1 text-xs text-warning">
        {{ t('relations.partialLoadFailed', { count: relationsStore.failedKeys.length }) }}
      </p>

      <div class="relative min-h-0 flex-1">
        <div v-if="relationsStore.loading" class="absolute inset-0 z-30 flex items-center justify-center bg-background">
          <div class="flex flex-col items-center gap-2">
            <Loader2 class="size-5 animate-spin text-muted-foreground" />
            <span class="text-xs text-muted-foreground">{{ t('relations.loading') }}</span>
          </div>
        </div>
        <ErCanvas
          ref="erCanvas"
          :tables="relationsStore.shownTables"
          :relations="allRelations"
          :fk-edges="relationsStore.fkEdges"
          :saved-positions="savedPositions"
          @positions-changed="onPositionsChanged"
          @delete-relation="removeRelation"
          @hide-table="relationsStore.hideTable"
          @add-tables="addTables"
          @pin-columns="relationsStore.pinColumns"
          @connect="connectColumns($event.from, '1', $event.to)"
        />
      </div>
    </section>

    <!-- right: relations list -->
    <aside class="flex w-64 shrink-0 flex-col border-l border-border bg-card">
      <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
        <span class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {{ t('relations.list') }} ({{ allRelations.length }})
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
          v-for="relation in allRelations"
          :key="relation.id"
          class="mb-1 flex items-center gap-1.5 rounded-md border px-1.5 py-1 font-mono text-xs"
          :class="isStale(relation) ? 'border-dashed border-border bg-muted/30 opacity-60' : 'border-border bg-background'"
          :title="`${relation.from_schema}.${relation.from_table}.${relation.from_column} → ${relation.to_schema}.${relation.to_table}.${relation.to_column}`"
        >
          <span class="truncate">
            {{ relation.from_table }}.{{ relation.from_column }} →
            {{ relation.to_table }}.{{ relation.to_column }}
          </span>
          <span
            v-if="relation.from_connection_id !== relation.to_connection_id"
            class="shrink-0 rounded bg-info/15 px-1 text-[9px] text-info"
          >
            ×2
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

      </div>
    </aside>

    <UiDialog v-if="confirmingClear" :title="t('relations.clearConfirmTitle')" @close="confirmingClear = false">
      <div class="space-y-3">
        <p class="text-xs">{{ t('relations.clearConfirmBody', { count: allRelations.length }) }}</p>
        <div class="flex justify-end gap-2 pt-1">
          <UiButton variant="default" @click="confirmingClear = false">{{ t('relations.cancel') }}</UiButton>
          <UiButton variant="danger" @click="clearRelations">{{ t('relations.clear') }}</UiButton>
        </div>
      </div>
    </UiDialog>

    <UiDialog v-if="draft" :title="t('relations.editTitle')" @close="draft = null">
      <div class="space-y-3">
        <p class="font-mono text-xs text-muted-foreground">
          {{ draft.from_schema }}.{{ draft.from_table }}.{{ draft.from_column }} →
          {{ draft.to_schema }}.{{ draft.to_table }}.{{ draft.to_column }}
        </p>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">{{ draft.from_table }}</span>
          <ErCardinalityToggle :value="draft.from_card" @select="(card) => setDraftCard('from', card)" />
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">{{ draft.to_table }}</span>
          <ErCardinalityToggle :value="draft.to_card" @select="(card) => setDraftCard('to', card)" />
        </div>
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
