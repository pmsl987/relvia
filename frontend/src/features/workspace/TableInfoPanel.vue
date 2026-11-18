<script setup lang="ts">
/**
 * Table-info view of the right dock: ordered property pairs from
 * metadata.table_info (server vocabulary, raw values, empties already
 * dropped at the source). A dumb renderer by design — adding a stat
 * means adding a query column, not UI code. Indexes live in the DDL
 * view, not here.
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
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
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex-1 overflow-auto p-2">
      <p v-if="loading" class="text-2xs text-muted-foreground">{{ t('workspace.loading') }}</p>
      <UiStatePanel v-else-if="error" :message="error" tone="error" mono />
      <template v-else-if="info">
        <div class="flex flex-col gap-0.5 text-2xs">
          <div v-for="property in info.properties" :key="property.name" class="flex gap-2">
            <span class="w-24 shrink-0 text-muted-foreground select-text">{{ property.name }}</span>
            <span class="min-w-0 flex-1 break-all select-text">{{ property.value }}</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
