<script setup lang="ts">
/**
 * Table-info view of the right dock: ordered property pairs from
 * metadata.table_info (the server's own terms, raw values, empties
 * already dropped at the source). A dumb renderer by design — adding
 * a stat means adding a query column, not UI code. Indexes live in
 * the DDL view, not here.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from 'lucide-vue-next'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import { fetchTableInfo, type TableInfo } from '@/api/metadata'
import { delayedTrue } from '@/lib/delayedTrue'
import { useWorkspaceStore } from '@/stores/workspace'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
}>()

const { t } = useI18n()
const info = ref<TableInfo | null>(null)
const error = ref('')
const loading = ref(false)
// The list stays mounted across a context switch or refresh; the
// spinner paints only once a load outlives the grace window.
const loadingPaint = delayedTrue(loading, 250)

// Async loads stamp the generation they started in; a context switch
// invalidates late arrivals.
let generation = 0

async function load(): Promise<void> {
  const stamp = ++generation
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

// The structure editor's apply runs statements against this table:
// the shown stats re-fetch (same generation guard as a context
// switch).
const workspace = useWorkspaceStore()
watch(
  () => workspace.structureApplied?.seq,
  (seq, previous) => {
    const applied = workspace.structureApplied
    if (
      seq === undefined ||
      seq === previous ||
      !applied ||
      applied.connectionId !== props.connectionId ||
      applied.schema !== props.schema ||
      applied.table !== props.table
    ) {
      return
    }
    void load()
  },
)

const showList = computed(() => error.value === '' && info.value !== null)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="relative flex-1 overflow-auto p-2">
      <UiStateBlock v-if="error" :message="error" tone="error" mono />
      <template v-else-if="showList">
        <div class="flex flex-col gap-0.5 text-2xs">
          <div v-for="property in info!.properties" :key="property.name" class="flex gap-2">
            <span class="w-24 shrink-0 text-muted-foreground select-text">{{ property.name }}</span>
            <span class="min-w-0 flex-1 break-all select-text">{{ property.value }}</span>
          </div>
        </div>
      </template>
      <p v-else class="text-2xs text-muted-foreground">{{ t('workspace.loading') }}</p>
      <div
        v-if="loadingPaint"
        class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/70"
      >
        <Loader2 class="size-4 animate-spin text-muted-foreground" />
      </div>
    </div>
  </div>
</template>
