<script setup lang="ts">
/**
 * The relations list (right panel): one row per relation with type and
 * cross-instance badges, stale detection, and per-row edit/remove.
 * Read-only projection of the store; actions bubble up to the host.
 */
import { useI18n } from 'vue-i18n'
import { Pencil, Trash2 } from 'lucide-vue-next'
import { useRelationsStore } from '@/stores/relations'
import { relationEndpoints, tableRefKey } from '@/lib/relationModel'
import type { Relation } from '@/api/relation'

defineEmits<{
  edit: [relation: Relation]
  remove: [id: string]
  clear: []
}>()

const { t } = useI18n()
const relationsStore = useRelationsStore()

/** A relation is stale only when an endpoint table is genuinely gone —
 *  tables that merely failed to load (connection down) don't count. */
function isStale(relation: Relation): boolean {
  const tables = relationsStore.tableByKey
  const failed = new Set(relationsStore.failedKeys)
  return relationEndpoints(relation).some(
    (endpoint) => !tables.has(tableRefKey(endpoint)) && !failed.has(tableRefKey(endpoint)),
  )
}
</script>

<template>
  <aside class="flex w-64 shrink-0 flex-col border-l border-border bg-card">
    <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
      <span class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
        {{ t('relations.list') }} ({{ relationsStore.relations.length }})
      </span>
      <button
        class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-error-text"
        :title="t('relations.clear')"
        @click="$emit('clear')"
      >
        <Trash2 class="size-3" />
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-auto p-1.5">
      <div
        v-for="relation in relationsStore.relations"
        :key="relation.id"
        class="mb-1 flex items-center gap-1.5 rounded border px-1.5 py-1 font-mono text-xs transition-colors hover:bg-foreground/5"
        :class="isStale(relation) ? 'border-dashed border-border bg-muted/30 opacity-60' : 'border-border bg-background'"
        :title="`${relation.from_schema}.${relation.from_table}.${relation.from_column} → ${relation.to_schema}.${relation.to_table}.${relation.to_column}`"
      >
        <span class="truncate">
          {{ relation.from_table }}.{{ relation.from_column }} →
          {{ relation.to_table }}.{{ relation.to_column }}
        </span>
        <span
          v-if="relation.from_connection_id !== relation.to_connection_id"
          class="shrink-0 rounded bg-info/12 px-1 text-4xs text-info-text"
        >
          ×2
        </span>
        <span class="shrink-0 rounded bg-primary/10 px-1 text-4xs text-primary">{{ relation.type }}</span>
        <span v-if="isStale(relation)" class="shrink-0 rounded bg-error/12 px-1 text-4xs text-error-text">
          {{ t('relations.stale') }}
        </span>
        <span class="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            :title="t('relations.edit')"
            @click="$emit('edit', relation)"
          >
            <Pencil class="size-3" />
          </button>
          <button
            class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-error/10 hover:text-error-text"
            :title="t('relations.remove')"
            @click="$emit('remove', relation.id)"
          >
            <Trash2 class="size-3" />
          </button>
        </span>
      </div>
    </div>
  </aside>
</template>
