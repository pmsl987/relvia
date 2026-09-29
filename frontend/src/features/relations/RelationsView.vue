<script setup lang="ts">
/**
 * Relations config — a full three-pane page (prototype layout):
 * data sources with table checkboxes (left), the ER canvas with the
 * connect-gesture hint bar (center), relations list and pending
 * inference (right). Authoring happens on the canvas.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowLeft,
  Check,
  GitBranch,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { useRelationsStore } from '@/stores/relations'
import { onErConnect, useErAuthoring, type AuthoringTarget } from './erAuthoring'
import ErCanvas from './ErCanvas.vue'
import {
  inferCandidates,
  initialMockRelations,
  MOCK_CONNECTION,
  MOCK_DECLARED_FKS,
  MOCK_TABLES,
  newRelationId,
} from './mockData'
import { RELATION_TYPES, type Relation, type RelationType } from './relationTypes'

const emit = defineEmits<{ back: [] }>()

const { t } = useI18n()

// Shared scope (sidebar source tree ↔ this view) lives in the store.
const relationsStore = useRelationsStore()

const relations = ref<Relation[]>([...initialMockRelations])

// Inference candidates: UI-layer only, confirm writes a real relation.
interface Candidate {
  fromTable: string
  fromColumn: string
  toTable: string
  toColumn: string
  type: RelationType
}

const candidates = ref<Candidate[]>([])

/** The relation being edited in the dialog: null = closed. */
const draft = ref<Relation | null>(null)

const schemaTables = computed(() =>
  MOCK_TABLES.filter((table) => table.schema === relationsStore.selectedSchema),
)

const shownTables = computed(() =>
  schemaTables.value.filter((table) => relationsStore.shownTableNames.includes(table.name)),
)

const tableByName = computed(() => new Map(schemaTables.value.map((table) => [table.name, table])))

/** Manual relations of the current schema. */
const schemaRelations = computed(() =>
  relations.value.filter((relation) => relation.fromSchema === relationsStore.selectedSchema),
)

/** Declared FKs of shown tables. */
const shownDeclaredFks = computed(() => {
  const result: { fromTable: string; fromColumn: string; toTable: string; toColumn: string }[] = []
  for (const table of shownTables.value) {
    for (const fk of MOCK_DECLARED_FKS[`${table.schema}.${table.name}`] ?? []) {
      result.push({ fromTable: table.name, ...fk })
    }
  }
  return result
})

/** FK columns per table (declared + manual) for canvas badges. */
const fkColumnsByTable = computed(() => {
  const map: Record<string, string[]> = {}
  const note = (table: string, column: string) => {
    ;(map[table] ??= []).push(column)
  }
  for (const edge of shownDeclaredFks.value) note(edge.fromTable, edge.fromColumn)
  for (const relation of schemaRelations.value) {
    note(relation.fromTable, relation.fromColumn)
    note(relation.toTable, relation.toColumn)
  }
  return map
})

function isStale(relation: Relation): boolean {
  return !tableByName.value.has(relation.toTable)
}

/** Both authoring gestures land here: create a relation (dedup by edge). */
function connectColumns(from: AuthoringTarget, to: AuthoringTarget): void {
  const duplicate = schemaRelations.value.some(
    (relation) =>
      relation.fromTable === from.table &&
      relation.fromColumn === from.column &&
      relation.toTable === to.table &&
      relation.toColumn === to.column,
  )
  if (duplicate) return
  relations.value.push({
    id: newRelationId(),
    connectionId: MOCK_CONNECTION.id,
    fromSchema: relationsStore.selectedSchema,
    fromTable: from.table,
    fromColumn: from.column,
    toSchema: relationsStore.selectedSchema,
    toTable: to.table,
    toColumn: to.column,
    type: '1:N',
    name: '',
    note: '',
  })
}

onErConnect(connectColumns)

// Esc: cancel a pending click-connect gesture.
const { source: authoringSource, cancel } = useErAuthoring()
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') cancel()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))

function runInference(): void {
  const existing = [
    ...schemaRelations.value.map((relation) => ({
      column: relation.fromColumn,
      toTable: relation.toTable,
    })),
    ...shownDeclaredFks.value.map((fk) => ({ column: fk.fromColumn, toTable: fk.toTable })),
  ]
  candidates.value = shownTables.value.flatMap((table) =>
    inferCandidates(table, MOCK_TABLES, existing).map((candidate) => ({
      fromTable: table.name,
      ...candidate,
    })),
  )
}

function confirmCandidate(candidate: Candidate): void {
  relations.value.push({
    id: newRelationId(),
    connectionId: MOCK_CONNECTION.id,
    fromSchema: relationsStore.selectedSchema,
    fromTable: candidate.fromTable,
    fromColumn: candidate.fromColumn,
    toSchema: relationsStore.selectedSchema,
    toTable: candidate.toTable,
    toColumn: candidate.toColumn,
    type: candidate.type,
    name: '',
    note: '',
  })
  dismissCandidate(candidate)
}

function dismissCandidate(candidate: Candidate): void {
  candidates.value = candidates.value.filter(
    (item) => item.fromTable !== candidate.fromTable || item.fromColumn !== candidate.fromColumn,
  )
}

function beginEdit(relation: Relation): void {
  draft.value = { ...relation }
}

function saveDraft(): void {
  if (!draft.value) return
  const existing = relations.value.find((relation) => relation.id === draft.value!.id)
  if (existing) {
    existing.type = draft.value.type
    existing.name = draft.value.name
  }
  draft.value = null
}

function removeRelation(id: string): void {
  relations.value = relations.value.filter((relation) => relation.id !== id)
}

function clearRelations(): void {
  relations.value = relations.value.filter((relation) => isStale(relation))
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
          <UiButton variant="default" size="sm" @click="runInference">
            <Sparkles class="size-3" />
            {{ t('relations.infer') }}
          </UiButton>
        </div>
      </div>

      <div class="relative min-h-0 flex-1">
        <ErCanvas
          :tables="shownTables"
          :relations="schemaRelations"
          :declared-fks="MOCK_DECLARED_FKS"
          :fk-columns-by-table="fkColumnsByTable"
          @connect="
            connectColumns(
              { table: $event.fromTable, column: $event.fromColumn },
              { table: $event.toTable, column: $event.toColumn },
            )
          "
        />
      </div>
    </section>

    <!-- right: relations list -->
    <aside class="flex w-64 shrink-0 flex-col border-l border-border bg-card">
      <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
        <span class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {{ t('relations.list') }}
        </span>
        <button
          class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-error"
          :title="t('relations.clear')"
          @click="clearRelations"
        >
          <Trash2 class="size-3" />
        </button>
      </div>

      <div class="min-h-0 flex-1 overflow-auto p-1.5">
        <!-- pending inference -->
        <div
          v-for="candidate in candidates"
          :key="candidate.fromTable + candidate.fromColumn + candidate.toTable"
          class="mb-1.5 rounded-md border border-dashed border-warning bg-warning/5 p-1.5"
        >
          <p class="truncate font-mono text-xs">
            {{ candidate.fromTable }}.{{ candidate.fromColumn }} →
            {{ candidate.toTable }}.{{ candidate.toColumn }}
          </p>
          <div class="mt-1 flex items-center gap-1">
            <span class="rounded bg-muted px-1 text-[9px] text-muted-foreground">
              {{ candidate.type }}
            </span>
            <span class="ml-auto flex items-center gap-1">
              <button
                class="cursor-pointer rounded p-0.5 text-success hover:bg-success/10"
                :title="t('relations.confirm')"
                @click="confirmCandidate(candidate)"
              >
                <Check class="size-3" />
              </button>
              <button
                class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent"
                :title="t('relations.reject')"
                @click="dismissCandidate(candidate)"
              >
                <X class="size-3" />
              </button>
            </span>
          </div>
        </div>

        <!-- manual relations -->
        <div
          v-for="relation in schemaRelations"
          :key="relation.id"
          class="mb-1 flex items-center gap-1.5 rounded-md border px-1.5 py-1 font-mono text-xs"
          :class="
            isStale(relation) ? 'border-dashed border-border bg-muted/30 opacity-60' : 'border-border bg-background'
          "
        >
          <span class="truncate">
            {{ relation.fromTable }}.{{ relation.fromColumn }} →
            {{ relation.toTable }}.{{ relation.toColumn }}
          </span>
          <span class="shrink-0 rounded bg-primary/10 px-1 text-[9px] text-primary">
            {{ relation.type }}
          </span>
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

        <!-- declared FKs: read-only -->
        <div
          v-for="fk in shownDeclaredFks"
          :key="fk.fromTable + fk.fromColumn + fk.toTable"
          class="mb-1 flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-1.5 py-1 font-mono text-xs text-muted-foreground"
        >
          <GitBranch class="size-3 shrink-0" />
          <span class="truncate">
            {{ fk.fromTable }}.{{ fk.fromColumn }} → {{ fk.toTable }}.{{ fk.toColumn }}
          </span>
          <span class="shrink-0 rounded bg-info/15 px-1 text-[9px] text-info">FK</span>
        </div>
      </div>
    </aside>

    <!-- edit dialog: details of one relation -->
    <UiDialog
      v-if="draft"
      :title="t('relations.editTitle')"
      @close="draft = null"
    >
      <div class="space-y-3">
        <p class="font-mono text-xs text-muted-foreground">
          {{ draft.fromTable }}.{{ draft.fromColumn }} → {{ draft.toTable }}.{{ draft.toColumn }}
        </p>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('relations.type') }}</span>
          <UiSelect
            v-model="draft.type"
            :options="RELATION_TYPES.map((type) => ({ value: type, label: type }))"
          />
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
