<script setup lang="ts">
/**
 * Data-source tree for the relations view, rendered inside the shared
 * shell sidebar: instances → schemas → table checkboxes (shown on canvas).
 * v1: one mock instance, schema sections flattened under it.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Database, Plus } from 'lucide-vue-next'
import { MOCK_CONNECTION, MOCK_TABLES } from './mockData'
import { useRelationsStore } from '@/stores/relations'

const { t } = useI18n()
const relations = useRelationsStore()

const sourceExpanded = ref(true)

const schemas = computed(() => [...new Set(MOCK_TABLES.map((table) => table.schema))])

const schemaTables = computed(() =>
  MOCK_TABLES.filter((table) => table.schema === relations.selectedSchema),
)
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="flex h-7 shrink-0 items-center justify-between border-b border-border px-2">
      <span class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {{ t('relations.sources') }}
      </span>
      <button
        class="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        :title="t('relations.addSource')"
      >
        <Plus class="size-3" />
      </button>
    </div>

    <div class="flex-1 overflow-auto p-1 text-[11px]">
      <button
        class="flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-accent"
        @click="sourceExpanded = !sourceExpanded"
      >
        <ChevronDown
          class="size-3 shrink-0 text-muted-foreground"
          :class="sourceExpanded ? '' : '-rotate-90'"
        />
        <Database class="size-3 shrink-0 text-muted-foreground" />
        <span class="truncate font-medium">{{ MOCK_CONNECTION.name }}</span>
        <span class="ml-auto shrink-0 text-[9px] text-muted-foreground">
          {{ relations.selectedSchema }}
        </span>
      </button>

      <div v-if="sourceExpanded" class="ml-3 mt-0.5">
        <button
          v-for="schema in schemas"
          :key="schema"
          class="flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-left hover:bg-accent"
          :class="schema === relations.selectedSchema ? 'font-medium text-primary' : 'text-muted-foreground'"
          @click="relations.selectedSchema = schema"
        >
          <Database class="size-3 shrink-0" />
          <span class="truncate font-mono">{{ schema }}</span>
        </button>

        <div class="mt-1 border-t border-border/60 pt-1">
          <label
            v-for="table in schemaTables"
            :key="table.name"
            class="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-accent"
          >
            <input
              type="checkbox"
              class="accent-[var(--primary)]"
              :checked="relations.shownTableNames.includes(table.name)"
              @change="relations.toggleTableShown(table.name)"
            />
            <span class="truncate font-mono">{{ table.name }}</span>
            <span class="ml-auto text-[9px] text-muted-foreground">{{ table.columns.length }}</span>
          </label>
        </div>
      </div>
    </div>
  </div>
</template>
