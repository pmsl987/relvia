<script setup lang="ts">
/**
 * Data-source tree for the relations view, rendered in the shell sidebar.
 * Reads connection metadata from the relations Pinia store (populated by
 * RelationsView on mount). Checking a table toggles it on the ER canvas.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Database, Plus } from 'lucide-vue-next'
import { useRelationsStore } from '@/stores/relations'

const { t } = useI18n()
const relations = useRelationsStore()

const emit = defineEmits<{ openConnections: [] }>()

const sourceExpanded = ref(true)

const schemaTables = computed(() =>
  relations.tables.filter((table) => table.schema === relations.selectedSchema),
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
        @click="emit('openConnections')"
      >
        <Plus class="size-3" />
      </button>
    </div>

    <div class="flex-1 overflow-auto p-1 text-[11px]">
      <p v-if="relations.metadataLoading" class="px-2 py-1 text-[10px] text-muted-foreground">
        {{ t('schemaTree.loading') }}
      </p>

      <template v-else>
        <button
          class="flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-accent"
          @click="sourceExpanded = !sourceExpanded"
        >
          <ChevronDown
            class="size-3 shrink-0 text-muted-foreground"
            :class="sourceExpanded ? '' : '-rotate-90'"
          />
          <Database class="size-3 shrink-0 text-muted-foreground" />
          <span class="truncate font-medium">{{ relations.connectionName }}</span>
        </button>

        <div v-if="sourceExpanded" class="ml-3 mt-0.5">
          <button
            v-for="schema in relations.schemas"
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
      </template>
    </div>
  </div>
</template>
