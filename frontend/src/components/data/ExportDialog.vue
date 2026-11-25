<script setup lang="ts">
/**
 * The advanced-export window (wizard form, one screen): scope, format,
 * and per-format encoding options over the same encoders and export
 * channel the quick path uses. Data-level hosts (table tab) pass the
 * live filter/order and the loaded page; object-level hosts (tree)
 * omit them and export the whole table.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { SelectOption } from '@/components/ui/UiSelect.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import { RpcError } from '@/api/rpc'
import { cancelQuery, executeQuery } from '@/api/query'
import { rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
import {
  downloadTextFile,
  exportFileName,
  toCsv,
  toJsonRecords,
  type ExportFormat,
  type NullLiteral,
} from '@/lib/exportData'
import { exportFullSet } from '@/lib/exportRun'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
  /** Data-level context: the tab's live WHERE text and effective
   *  order; the loaded page enables the loaded scope. */
  where?: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
  loaded?: { columns: string[]; rows: unknown[][] } | null
}>()
const emit = defineEmits<{
  close: []
  notice: [payload: { message: string; tone: 'attention' | 'success' }]
}>()

const { t } = useI18n()
// The dialog's presence lease: the server export stream renews while
// the dialog lives, and the server reaps it when the dialog closes.
const lease = useQueryLease()

const scope = ref<'all' | 'loaded'>('all')
const format = ref<ExportFormat>('csv')
const delimiter = ref<',' | ';' | '\t'>(',')
const nullLiteral = ref<NullLiteral>('\\N')
const formulaGuard = ref(true)
const bom = ref(true)
const header = ref(true)
const indent = ref(false)
const exporting = ref(false)

const scopeOptions = computed<SelectOption[]>(() => {
  if (props.loaded) {
    return [
      { value: 'all', label: t('exportDialog.scopeAllFiltered', { count: scopeTotal.value ?? '…' }) },
      { value: 'loaded', label: t('exportDialog.scopeLoaded', { count: props.loaded.rows.length }) },
    ]
  }
  return [{ value: 'all', label: t('exportDialog.scopeAllPlain') }]
})

// The filtered row total, counted once for the scope readout: the tab
// keeps no total (a COUNT on a big table costs seconds per load), so
// the export asks for it when it opens.
const scopeTotal = ref<number | null>(null)
const scopeQueryId = uuid()

onMounted(async () => {
  if (props.where === undefined) return
  try {
    const counted = await executeQuery({
      conn_id: props.connectionId,
      schema: props.schema,
      table: props.table,
      where: props.where,
      page: { offset: 0, limit: 1 },
      include_total: true,
      query_id: scopeQueryId,
    })
    scopeTotal.value = counted.total ?? null
  } catch {
    // A failed count leaves the readout at its ellipsis; the export
    // itself reports through the notice.
  }
})

onBeforeUnmount(() => {
  void cancelQuery(scopeQueryId).catch(() => {})
})

const formatOptions = computed<SelectOption[]>(() => [
  { value: 'csv', label: t('exportMenu.csv') },
  { value: 'json', label: t('exportMenu.json') },
])

const delimiterOptions = computed<SelectOption[]>(() => [
  { value: ',', label: t('exportDialog.delimComma') },
  { value: ';', label: t('exportDialog.delimSemicolon') },
  { value: '\t', label: t('exportDialog.delimTab') },
])

const nullOptions = computed<SelectOption[]>(() => [
  { value: '\\N', label: t('exportDialog.nullBackslash') },
  { value: 'NULL', label: t('exportDialog.nullWord') },
  { value: 'EMPTY', label: t('exportDialog.nullEmpty') },
])

const csvOptions = () => ({
  delimiter: delimiter.value,
  nullLiteral: nullLiteral.value,
  formulaGuard: formulaGuard.value,
  bom: bom.value,
  header: header.value,
})

async function run(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  try {
    if (scope.value === 'loaded' && props.loaded) {
      const content =
        format.value === 'csv'
          ? toCsv(props.loaded.columns, props.loaded.rows, csvOptions())
          : toJsonRecords(props.loaded.columns, props.loaded.rows, { indent: indent.value })
      downloadTextFile(
        exportFileName(props.schema, props.table, format.value),
        content,
        format.value === 'csv' ? 'text/csv' : 'application/json',
      )
      emit('close')
      return
    }
    const outcome = await exportFullSet(
      lease,
      {
        conn_id: props.connectionId,
        schema: props.schema,
        table: props.table,
        where: props.where || undefined,
        order: props.order,
        filename: exportFileName(props.schema, props.table, format.value),
      },
      format.value,
      format.value === 'csv' ? { csv: csvOptions() } : { json: { indent: indent.value } },
    )
    if (outcome.kind === 'saved') {
      emit('notice', { message: t('exportMenu.done', { count: outcome.count, path: outcome.path }), tone: 'success' })
    }
    if (outcome.kind !== 'cancelled') emit('close')
  } catch (error) {
    emit('notice', {
      message: error instanceof RpcError ? rpcErrorMessage(error) : String(error),
      tone: 'attention',
    })
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <UiWindow :title="t('exportDialog.title')" class="w-[36rem]">
    <div class="flex flex-col gap-3 p-4">
      <div class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('exportDialog.scope') }}</span>
          <UiSelect v-model="scope" :options="scopeOptions" size="md" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('exportDialog.format') }}</span>
          <UiSelect v-model="format" :options="formatOptions" size="md" />
        </label>
      </div>

      <div v-if="format === 'csv'" class="grid grid-cols-2 gap-3">
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('exportDialog.delimiter') }}</span>
          <UiSelect v-model="delimiter" :options="delimiterOptions" size="md" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-muted-foreground">{{ t('exportDialog.nullLiteral') }}</span>
          <UiSelect v-model="nullLiteral" :options="nullOptions" size="md" />
        </label>
        <div class="col-span-2 flex flex-col gap-1.5">
          <UiCheckbox v-model="header">{{ t('exportDialog.header') }}</UiCheckbox>
          <UiCheckbox v-model="bom">{{ t('exportDialog.bom') }}</UiCheckbox>
          <UiCheckbox v-model="formulaGuard">{{ t('exportDialog.formulaGuard') }}</UiCheckbox>
        </div>
      </div>
      <div v-else>
        <UiCheckbox v-model="indent">{{ t('exportDialog.indent') }}</UiCheckbox>
      </div>

      <div class="mt-1 flex items-center justify-end gap-2">
        <UiButton variant="ghost" size="sm" @click="emit('close')">
          {{ t('exportDialog.cancel') }}
        </UiButton>
        <UiButton variant="default" size="sm" :disabled="exporting" @click="run">
          <Loader2 v-if="exporting" class="size-3 animate-spin" />
          {{ t('exportDialog.run') }}
        </UiButton>
      </div>
    </div>
  </UiWindow>
</template>
