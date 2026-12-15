<script setup lang="ts">
/**
 * DDL view of the right dock: SHOW CREATE TABLE for the inspected
 * table, highlighted read-only text (SqlTextView). The copy verb
 * lives in the dock header (App.vue) and reads the exposed
 * copy/hasDdl. Follows the captured context — no state of its own
 * beyond the generation guard.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from 'lucide-vue-next'
import UiStateBlock from '@/components/ui/UiStateBlock.vue'
import { execSql } from '@/api/query'
import { copyText } from '@/lib/clipboard'
import { delayedTrue } from '@/lib/delayedTrue'
import { useWorkspaceStore } from '@/stores/workspace'
import SqlTextView from '@/components/sql/SqlTextView.vue'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
}>()

const { t } = useI18n()
const ddl = ref('')
const hasLoaded = ref(false)

function esc(identifier: string): string {
  return identifier.replace(/`/g, '``')
}
const error = ref('')
const loading = ref(false)
// The reader stays mounted across a context switch or refresh; the
// spinner appears next to the title once a load outlives the grace
// window — a fast one swaps the text with no flash at all.
const loadingPaint = delayedTrue(loading, 250)

// Async loads stamp the generation they started in; a tab switch
// invalidates late arrivals.
let generation = 0

async function load(): Promise<void> {
  const stamp = ++generation
  error.value = ''
  loading.value = true
  try {
    const result = await execSql({
      conn_id: props.connectionId,
      schema: props.schema,
      // Fully qualified (the tab's schema may differ from the
      // connection default); backticks double inside identifiers.
      sql: `SHOW CREATE TABLE \`${esc(props.schema)}\`.\`${esc(props.table)}\``,
    })
    if (stamp !== generation) return
    // Row shape: [Table, 'Create Table']
    ddl.value = String(result.rows[0]?.[1] ?? '')
    hasLoaded.value = true
  } catch (e) {
    if (stamp !== generation) return
    error.value = String(e)
  } finally {
    if (stamp === generation) loading.value = false
  }
}

watch(() => [props.connectionId, props.schema, props.table], () => void load(), { immediate: true })

// The structure editor's apply runs statements against this table:
// the shown DDL re-fetches (same generation guard as a context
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

const showText = computed(() => error.value === '' && (hasLoaded.value || loading.value))

// Copyable only while what is shown is current: a context switch or
// refetch keeps the previous load's text in `ddl` until its own
// response lands, and a failed load keeps it under the error block —
// either state would copy stale DDL.
const hasDdl = computed(() => error.value === '' && !loading.value && ddl.value !== '')

function copy(): void {
  copyText(ddl.value)
}

defineExpose({ copy, hasDdl })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="relative flex min-h-0 flex-1 flex-col p-2">
      <UiStateBlock v-if="error" :message="error" tone="error" mono />
      <SqlTextView v-else-if="showText" :text="ddl" />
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
