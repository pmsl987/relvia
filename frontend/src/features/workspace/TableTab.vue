<script setup lang="ts">
/**
 * One open table: loads metadata + the first page, renders the filter
 * bar, data grid and pagination footer.
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import DataTable from '@/components/data/DataTable.vue'
import { RpcError } from '@/api/rpc'
import {
  fetchColumns,
  type ColumnMeta,
} from '@/features/schema-tree/schemaTree'
import { rpcErrorMessage } from '@/lib/errors'
import type { TableTab as TableTabInfo } from '@/stores/workspace'
import FilterBar from './FilterBar.vue'
import { executeQuery, type QueryResult } from './tableQuery'

const props = defineProps<{ tab: TableTabInfo }>()

const { t } = useI18n()

const PAGE_SIZE = 100

const columnsMeta = ref<ColumnMeta[]>([])
const result = ref<QueryResult | null>(null)
const loading = ref(false)
const error = ref('')
const activeFilter = ref<unknown | undefined>(undefined)

const primaryKey = ref<string | undefined>(undefined)

async function load(pageOffset = 0): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    result.value = await executeQuery({
      conn_id: props.tab.connectionId,
      schema: props.tab.schema,
      table: props.tab.table,
      filter: activeFilter.value,
      page: { offset: pageOffset, limit: PAGE_SIZE },
      include_total: pageOffset === 0,
    })
  } catch (e) {
    error.value = e instanceof RpcError ? rpcErrorMessage(e) : String(e)
  } finally {
    loading.value = false
  }
}

function onFilterExecute(filter: unknown | undefined): void {
  activeFilter.value = filter
  void load(0)
}

onMounted(async () => {
  try {
    columnsMeta.value = await fetchColumns(
      props.tab.connectionId,
      props.tab.schema,
      props.tab.table,
    )
    primaryKey.value = columnsMeta.value.find((column) => column.is_primary)?.name
  } catch {
    // Column metadata is decorative (PK badge); the query result carries
    // the authoritative column list.
  }
  await load(0)
})

function nextPage(): void {
  if (result.value) void load(result.value.page.offset + PAGE_SIZE)
}

function prevPage(): void {
  if (result.value) void load(Math.max(0, result.value.page.offset - PAGE_SIZE))
}

function hasPrev(): boolean {
  return !!result.value && result.value.page.offset > 0
}

function hasNext(): boolean {
  if (!result.value) return false
  if (result.value.total !== undefined) {
    return result.value.page.offset + PAGE_SIZE < result.value.total
  }
  return result.value.rows.length === PAGE_SIZE
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <!-- filter bar -->
    <div class="shrink-0 border-b border-border">
      <FilterBar :columns="columnsMeta" @execute="onFilterExecute" />
    </div>

    <p v-if="error" class="px-3 py-2 text-xs text-error">{{ error }}</p>
    <p v-else-if="loading && !result" class="px-3 py-2 text-xs text-muted-foreground">
      {{ t('workspace.loading') }}
    </p>

    <DataTable
      v-else-if="result"
      :columns="result.columns"
      :rows="result.rows"
      :primary-key="primaryKey"
    />

    <!-- pagination footer -->
    <div
      v-if="result"
      class="flex h-7 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-[10px] text-muted-foreground"
    >
      <span>
        {{ t('workspace.rows', { count: result.rows.length }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </span>
      <div class="flex items-center gap-1">
        <UiButton variant="ghost" size="sm" :disabled="!hasPrev()" @click="prevPage">‹</UiButton>
        <span>{{ result.page.offset + 1 }}–{{ result.page.offset + result.rows.length }}</span>
        <UiButton variant="ghost" size="sm" :disabled="!hasNext()" @click="nextPage">›</UiButton>
      </div>
    </div>
  </div>
</template>
