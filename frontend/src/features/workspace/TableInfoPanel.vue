<script setup lang="ts">
/**
 * Table-info view of the right dock: storage statistics and indexes
 * from metadata.table_info. Empty-valued stats hide (InnoDB leaves
 * UPDATE_TIME NULL most of the time — a wall of dashes helps nobody);
 * views carry no stats worth showing beyond their kind.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import { fetchTableInfo, type TableInfo } from '@/api/metadata'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
}>()

const { t } = useI18n()
const info = ref<TableInfo | null>(null)
const error = ref('')
const loading = ref(false)

// Async loads stamp the generation they started in; a context switch
// invalidates late arrivals.
let generation = 0

async function load(): Promise<void> {
  const stamp = ++generation
  info.value = null
  error.value = ''
  loading.value = true
  try {
    const result = await fetchTableInfo(props.connectionId, props.schema, props.table)
    if (stamp !== generation) return
    info.value = result
  } catch (e) {
    if (stamp !== generation) return
    error.value = String(e)
  } finally {
    if (stamp === generation) loading.value = false
  }
}

watch(() => [props.connectionId, props.schema, props.table], () => void load(), { immediate: true })

const numberFormat = new Intl.NumberFormat()
const formatNumber = (value: number): string => numberFormat.format(value)

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ${units[unit]}`
}

/** Rows shown for the stats block; empty values drop out. */
const stats = computed(() => {
  const data = info.value
  if (!data) return []
  const rows: { label: string; value: string }[] = [
    { label: t('workspace.info.kind'), value: data.kind === 'view' ? t('workspace.info.kindView') : t('workspace.info.kindTable') },
    { label: t('workspace.info.engine'), value: data.engine },
    { label: t('workspace.info.rowFormat'), value: data.row_format },
    { label: t('workspace.info.rows'), value: data.kind === 'table' ? formatNumber(data.rows_est) : '' },
    { label: t('workspace.info.dataSize'), value: data.data_length ? formatBytes(data.data_length) : '' },
    { label: t('workspace.info.indexSize'), value: data.index_length ? formatBytes(data.index_length) : '' },
    { label: t('workspace.info.autoIncrement'), value: data.auto_increment ? formatNumber(data.auto_increment) : '' },
    { label: t('workspace.info.collation'), value: data.collation },
    { label: t('workspace.info.createdAt'), value: data.created_at },
    { label: t('workspace.info.updatedAt'), value: data.updated_at },
    { label: t('workspace.info.comment'), value: data.comment },
  ]
  return rows.filter((row) => row.value !== '')
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex-1 overflow-auto p-2">
      <p v-if="loading" class="text-2xs text-muted-foreground">{{ t('workspace.loading') }}</p>
      <UiStatePanel v-else-if="error" :message="error" tone="error" mono />
      <template v-else-if="info">
        <div class="mb-3 flex flex-col gap-0.5 text-2xs">
          <div v-for="row in stats" :key="row.label" class="flex gap-2">
            <span class="w-16 shrink-0 text-muted-foreground">{{ row.label }}</span>
            <span class="min-w-0 flex-1 break-all select-text">{{ row.value }}</span>
          </div>
        </div>
        <template v-if="info.kind === 'table' && info.indexes.length">
          <p class="mb-1 text-3xs uppercase tracking-wide text-muted-foreground">
            {{ t('workspace.info.indexes') }}
          </p>
          <div class="flex flex-col gap-1.5">
            <div v-for="index in info.indexes" :key="index.name">
              <div class="flex items-center gap-1.5 text-2xs">
                <span class="font-mono select-text">{{ index.name }}</span>
                <UiBadge v-if="index.unique">UNIQUE</UiBadge>
                <span class="text-3xs text-muted-foreground">{{ index.kind }}</span>
                <span
                  v-if="index.cardinality != null"
                  class="ml-auto font-mono text-3xs text-muted-foreground select-text"
                >
                  {{ formatNumber(index.cardinality) }}
                </span>
              </div>
              <p class="font-mono text-3xs text-muted-foreground select-text">
                {{ index.columns.join(', ') }}
              </p>
            </div>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>
