<script setup lang="ts">
/**
 * DDL view of the right dock: SHOW CREATE TABLE for the active table
 * tab, plain mono text with a copy action. Follows the focused tab —
 * no state of its own beyond the generation guard.
 */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'
import { execSql } from './tableQuery'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
}>()

const { t } = useI18n()
const ddl = ref('')

function esc(identifier: string): string {
  return identifier.replace(/`/g, '``')
}
const error = ref('')
const loading = ref(false)

// Async loads stamp the generation they started in; a tab switch
// invalidates late arrivals.
let generation = 0

async function load(): Promise<void> {
  const stamp = ++generation
  ddl.value = ''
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
  } catch (e) {
    if (stamp !== generation) return
    error.value = String(e)
  } finally {
    if (stamp === generation) loading.value = false
  }
}

watch(() => [props.connectionId, props.schema, props.table], () => void load(), { immediate: true })

function copy(): void {
  void navigator.clipboard?.writeText(ddl.value)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex-1 overflow-auto p-2">
      <p v-if="loading" class="text-2xs text-muted-foreground">{{ t('workspace.loading') }}</p>
      <UiStatePanel v-else-if="error" :message="error" tone="error" mono />
      <pre
        v-else
        class="selectable font-mono text-2xs leading-5 whitespace-pre-wrap text-foreground"
      >{{ ddl }}</pre>
    </div>
    <div class="flex h-7 shrink-0 items-center justify-end border-t border-border px-1">
      <UiIconButton :icon="Copy" :title="t('tableMenu.copyName')" :disabled="!ddl" @click="copy" />
    </div>
  </div>
</template>
