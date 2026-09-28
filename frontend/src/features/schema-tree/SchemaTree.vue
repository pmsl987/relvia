<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RpcError } from '@/api/rpc'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { listConnections, type ConnConfig } from '@/features/connections/connection'
import { rpcErrorMessage } from '@/lib/errors'
import {
  ChevronDown,
  ChevronRight,
  Database,
  GitBranch,
  KeyRound,
  Table as TableIcon,
} from 'lucide-vue-next'
import {
  fetchColumns,
  fetchForeignKeys,
  fetchSchemas,
  fetchTables,
  isSystemSchema,
  sortSchemas,
  type ColumnMeta,
  type FK,
  type Schema,
  type TableMeta,
} from './schemaTree'

const SELECTED_KEY = 'kingfisher.selectedConnection'

const { t } = useI18n()

const connections = ref<ConnConfig[]>([])
const selectedConnectionId = ref(localStorage.getItem(SELECTED_KEY) ?? '')
const loadingConnections = ref(true)

const schemas = ref<Schema[]>([])
const loadingSchemas = ref(false)
const treeError = ref('')

const search = ref('')
const expandedSchemas = ref(new Set<string>())
const expandedTables = ref(new Set<string>())
const tablesBySchema = ref<Record<string, TableMeta[]>>({})
const columnsByTable = ref<Record<string, ColumnMeta[]>>({})
const foreignKeysByTable = ref<Record<string, FK[]>>({})

const connectionOptions = computed(() =>
  connections.value.map((config) => ({ value: config.id, label: config.name })),
)

/** FK edges indexed by column name for badge lookup. */
function foreignKeyOf(schemaName: string, tableName: string, column: string): FK | undefined {
  return (foreignKeysByTable.value[`${schemaName}.${tableName}`] ?? []).find(
    (fk) => fk.column === column,
  )
}

const visibleSchemas = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return schemas.value
  return schemas.value.filter(
    (schema) =>
      schema.name.toLowerCase().includes(keyword) ||
      (tablesBySchema.value[schema.name] ?? []).some((table) =>
        table.name.toLowerCase().includes(keyword),
      ),
  )
})

function visibleTables(schemaName: string): TableMeta[] {
  const tables = tablesBySchema.value[schemaName] ?? []
  const keyword = search.value.trim().toLowerCase()
  if (!keyword || schemaName.toLowerCase().includes(keyword)) return tables
  return tables.filter((table) => table.name.toLowerCase().includes(keyword))
}

async function loadConnections(): Promise<void> {
  loadingConnections.value = true
  try {
    connections.value = await listConnections()
    if (!connections.value.some((c) => c.id === selectedConnectionId.value)) {
      selectedConnectionId.value = connections.value[0]?.id ?? ''
    }
  } finally {
    loadingConnections.value = false
  }
}

// immediate: a stored id must load schemas on mount too — a change-only
// watch would stay silent when the initial value already matches.
watch(
  selectedConnectionId,
  (id) => {
    localStorage.setItem(SELECTED_KEY, id)
    schemas.value = []
    tablesBySchema.value = {}
    columnsByTable.value = {}
    foreignKeysByTable.value = {}
    expandedSchemas.value = new Set()
    expandedTables.value = new Set()
    if (id) void loadSchemas(id)
  },
  { immediate: true },
)

async function loadSchemas(connectionId: string): Promise<void> {
  loadingSchemas.value = true
  treeError.value = ''
  try {
    schemas.value = sortSchemas(await fetchSchemas(connectionId))
  } catch (error) {
    treeError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
  } finally {
    loadingSchemas.value = false
  }
}

async function toggleSchema(schemaName: string): Promise<void> {
  const expanded = expandedSchemas.value
  if (expanded.has(schemaName)) {
    expanded.delete(schemaName)
    return
  }
  expanded.add(schemaName)
  if (!tablesBySchema.value[schemaName] && selectedConnectionId.value) {
    try {
      tablesBySchema.value[schemaName] = await fetchTables(selectedConnectionId.value, schemaName)
    } catch (error) {
      treeError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    }
  }
}

function tableKey(schemaName: string, tableName: string): string {
  return `${schemaName}.${tableName}`
}

async function toggleTable(schemaName: string, tableName: string): Promise<void> {
  const key = tableKey(schemaName, tableName)
  const expanded = expandedTables.value
  if (expanded.has(key)) {
    expanded.delete(key)
    return
  }
  expanded.add(key)
  if (!columnsByTable.value[key] && selectedConnectionId.value) {
    try {
      const [columns, foreignKeys] = await Promise.all([
        fetchColumns(selectedConnectionId.value, schemaName, tableName),
        fetchForeignKeys(selectedConnectionId.value, schemaName, tableName),
      ])
      columnsByTable.value[key] = columns
      foreignKeysByTable.value[key] = foreignKeys
    } catch (error) {
      treeError.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    }
  }
}

onMounted(loadConnections)
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- connection selector -->
    <div class="border-b border-border p-1.5">
      <UiSelect
        v-model="selectedConnectionId"
        :options="connectionOptions"
        :placeholder="t('schemaTree.selectConnection')"
        compact
      />
      <div class="mt-1.5">
        <UiInput v-model="search" :placeholder="t('schemaTree.search')" compact />
      </div>
    </div>

    <div class="flex-1 overflow-auto p-1 text-[11px]">
      <p
        v-if="loadingConnections || loadingSchemas"
        class="px-2 py-1 text-[10px] text-muted-foreground"
      >
        {{ t('schemaTree.loading') }}
      </p>
      <p v-else-if="treeError" class="px-2 py-1 text-[10px] text-error">{{ treeError }}</p>
      <p v-else-if="!selectedConnectionId" class="px-2 py-1 text-[10px] text-muted-foreground">
        {{ t('schemaTree.empty') }}
      </p>

      <template v-else>
        <div v-for="schema in visibleSchemas" :key="schema.name">
          <button
            class="flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left hover:bg-accent"
            @click="toggleSchema(schema.name)"
          >
            <component
              :is="expandedSchemas.has(schema.name) ? ChevronDown : ChevronRight"
              class="size-3 shrink-0 text-muted-foreground"
            />
            <Database class="size-3 shrink-0 text-muted-foreground" />
            <span
              class="truncate"
              :class="isSystemSchema(schema.name) ? 'text-muted-foreground' : 'font-medium'"
            >
              {{ schema.name }}
            </span>
          </button>

          <div v-if="expandedSchemas.has(schema.name)" class="ml-3">
            <div v-for="table in visibleTables(schema.name)" :key="table.name">
              <button
                class="flex w-full cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-left hover:bg-accent"
                @click="toggleTable(schema.name, table.name)"
              >
                <component
                  :is="
                    expandedTables.has(tableKey(schema.name, table.name))
                      ? ChevronDown
                      : ChevronRight
                  "
                  class="size-3 shrink-0 text-muted-foreground"
                />
                <TableIcon class="size-3 shrink-0 text-muted-foreground" />
                <span class="truncate">{{ table.name }}</span>
                <span v-if="table.kind === 'view'" class="text-[9px] text-info">V</span>
                <span class="ml-auto shrink-0 text-[9px] text-muted-foreground">
                  {{ table.rows_est > 0 ? table.rows_est.toLocaleString() : '' }}
                </span>
              </button>

              <div v-if="expandedTables.has(tableKey(schema.name, table.name))" class="ml-5">
                <div
                  v-for="column in columnsByTable[tableKey(schema.name, table.name)] ?? []"
                  :key="column.name"
                  class="flex items-center gap-1 px-1.5 py-0.5 font-mono text-[10px]"
                >
                  <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
                  <UiBadge v-if="column.is_primary" variant="primary">
                    <KeyRound class="size-2.5" />
                    PK
                  </UiBadge>
                  <UiBadge
                    v-if="foreignKeyOf(schema.name, table.name, column.name)"
                    variant="info"
                    :title="`${schema.name}.${table.name}.${column.name} → ${
                      foreignKeyOf(schema.name, table.name, column.name)!.ref_table
                    }.${foreignKeyOf(schema.name, table.name, column.name)!.ref_column}`"
                  >
                    <GitBranch class="size-2.5" />
                    FK
                  </UiBadge>
                  <span class="ml-auto shrink-0 text-muted-foreground">{{ column.type }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
