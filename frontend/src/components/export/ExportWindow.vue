<script setup lang="ts">
/**
 * The advanced-export window (one screen): the format axis with its
 * per-format encoding options and a footer owning the run states —
 * idle / running, the failed row and the done row both riding in
 * idle so the form stays live for the next run. The window is a
 * fixed frame at every format. Data-level hosts pass the
 * filter/order snapshot taken at open; object-level hosts omit them
 * and export the whole table. Both shells stream server-side: the
 * desktop writes the assembled path (directory + name + suffix), the
 * browser writes a server temp file and opens the one-shot download
 * it returns.
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, CircleStop, Loader2, TriangleAlert } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { SegmentedOption } from '@/components/ui/UiSegmented.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import { RpcError, isDesktop } from '@/api/rpc'
import { cancelQuery } from '@/api/query'
import { documentsDir } from '@/api/system'
import { rpcErrorMessage } from '@/lib/errors'
import { uuid } from '@/lib/id'
import { useQueryLease } from '@/lib/queryLease'
import { useRiskGuard } from '@/lib/riskGuard'
import {
  exportFileName,
  type CsvOptions,
  type ExportFormat,
  type JsonOptions,
  type NullLiteral,
  type SqlOptions,
  type XlsxOptions,
} from '@/lib/exportData'
import { assemblePath, exportToPath, openDownload } from '@/lib/exportRun'

const props = defineProps<{
  connectionId: string
  schema: string
  table: string
  /** The filter/order snapshot taken at open: tab changes during the
   *  run never reach here. Absent on the tree host — the whole table
   *  exports. */
  where?: string
  order?: { column: string; dir: 'asc' | 'desc' }[]
  /** The host tab's id; absent on the tree host. */
  tabId?: string
}>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const desktop = isDesktop()
// The dialog's presence lease: the server export stream renews while
// the window lives, and the server reaps it when the window closes.
const lease = useQueryLease()

const format = ref<ExportFormat>('csv')
const delimiter = ref<',' | ';' | '\t'>(',')
const nullLiteral = ref<NullLiteral>('\\N')
const header = ref(true)
const bom = ref(true)
const formulaGuard = ref(true)
const records = ref<'compact' | 'indented'>('compact')
const cellType = ref<'numeric' | 'text'>('numeric')
const insertVerb = ref<'insert' | 'insert_ignore' | 'replace'>('insert')
// An empty field means the server default; the cap mirrors the
// backend's exportMaxBatchRows (spec-api §8: 1–1000).
const batchRows = ref<number | null>(100)
const ddl = ref(false)

// ---- the run state machine: the footer moves only on the export
// call's own settle — a settled cancel returns to idle, a settled run
// to idle with the done row, anything else to idle with the failed
// row. Done and failed are rows riding in idle, never phases: the
// form stays live for the next run.
type Phase = 'idle' | 'running'
const phase = ref<Phase>('idle')
const failure = ref<string | null>(null)
const success = ref(false)
const doneCount = ref(0)
const donePath = ref('')
const cancelInFlight = ref(false)
const exportId = ref('')

// The run registers into the close guards: the window itself stops
// being closable, and the app-level exit handshake asks.
useRiskGuard(props.tabId, () => phase.value === 'running', () => 0)

const formatOptions = computed<SegmentedOption[]>(() => [
  { value: 'csv', label: t('export.csv') },
  { value: 'xlsx', label: t('export.xlsx') },
  { value: 'sql', label: t('export.sql') },
  { value: 'json', label: t('export.json') },
])

const delimiterOptions = computed<SegmentedOption[]>(() => [
  { value: ',', label: t('export.delimComma') },
  { value: ';', label: t('export.delimSemicolon') },
  { value: '\t', label: t('export.delimTab') },
])

const nullOptions = computed<SegmentedOption[]>(() => [
  { value: '\\N', label: t('export.nullBackslash') },
  { value: 'NULL', label: t('export.nullWord') },
  { value: 'EMPTY', label: t('export.nullEmpty') },
])

const recordsOptions = computed<SegmentedOption[]>(() => [
  { value: 'compact', label: t('export.recordsCompact') },
  { value: 'indented', label: t('export.recordsIndented') },
])

const cellTypeOptions = computed<SegmentedOption[]>(() => [
  { value: 'numeric', label: t('export.cellNumeric') },
  { value: 'text', label: t('export.cellText') },
])

const insertVerbOptions = computed<SegmentedOption[]>(() => [
  { value: 'insert', label: t('export.verbInsert') },
  { value: 'insert_ignore', label: t('export.verbInsertIgnore') },
  { value: 'replace', label: t('export.verbReplace') },
])

// The batch field is free-typed: keep only digits, clamp past the
// server cap (spec-api §8), and an empty field stays null — the wire
// omits it and the server applies its own default.
const batchRowsText = computed({
  get: () => (batchRows.value === null ? '' : String(batchRows.value)),
  set: (value: string) => {
    const digits = value.replace(/\D/g, '')
    batchRows.value = digits === '' ? null : Math.min(Number(digits), 1000)
  },
})

// ---- the destination row: the name pre-fills from the target on
// both shells, so the window ships ready to run; the directory is
// the OS documents dir (desktop) or the native picker's answer.
const dir = ref('')
const fileBase = ref(stripSuffix(exportFileName(props.schema, props.table, format.value)))
const fileName = computed(() => `${fileBase.value}.${format.value}`)
function stripSuffix(name: string): string {
  return name.replace(/\.[a-z]+$/i, '')
}
function sanitizeFileName(value: string): string {
  return value.replace(/[/\\:*?"<>|]/g, '')
}
function onNameInput(value: string): void {
  fileBase.value = sanitizeFileName(value)
}

async function changeDir(): Promise<void> {
  const { Dialogs } = await import('@wailsio/runtime')
  const picked = await Dialogs.OpenFile({
    CanChooseDirectories: true,
    CanChooseFiles: false,
    CanCreateDirectories: true,
  })
  const first = Array.isArray(picked) ? picked[0] : picked
  if (first) dir.value = first
}

// The desktop pre-fills the directory from the OS documents dir at
// mount; a failed lookup or an already-picked directory falls back
// to the manual picker flow — exporting waits for a directory either
// way.
if (desktop) {
  onMounted(async () => {
    try {
      const resolved = await documentsDir()
      if (resolved.dir && !dir.value) dir.value = resolved.dir
    } catch {
      // No default is invented; the picker flow is the fallback.
    }
  })
}

function encodingOptions(): { csv?: CsvOptions; json?: JsonOptions; xlsx?: XlsxOptions; sql?: SqlOptions } {
  if (format.value === 'xlsx') return { xlsx: { cellType: cellType.value } }
  if (format.value === 'json') return { json: { indent: records.value === 'indented' } }
  if (format.value === 'sql') {
    return {
      sql: {
        insertVerb: insertVerb.value,
        batchRows: batchRows.value ?? undefined,
        ddl: ddl.value,
      },
    }
  }
  return {
    csv: {
      delimiter: delimiter.value,
      nullLiteral: nullLiteral.value,
      formulaGuard: formulaGuard.value,
      bom: bom.value,
      header: header.value,
    },
  }
}

async function run(): Promise<void> {
  if (phase.value === 'running') return
  if (!fileBase.value || (desktop && !dir.value)) return
  phase.value = 'running'
  failure.value = null
  success.value = false
  exportId.value = uuid()
  try {
    const outcome = await exportToPath(
      lease,
      desktop
        ? {
            conn_id: props.connectionId,
            schema: props.schema,
            table: props.table,
            where: props.where,
            order: props.order,
            path: assemblePath(dir.value, fileName.value),
          }
        : {
            conn_id: props.connectionId,
            schema: props.schema,
            table: props.table,
            where: props.where,
            order: props.order,
            path: '',
            filename: fileName.value,
          },
      format.value,
      encodingOptions(),
      { exportId: exportId.value },
    )
    doneCount.value = outcome.count
    donePath.value = desktop ? outcome.path : fileName.value
    if (outcome.download) openDownload(outcome.download)
    success.value = true
    phase.value = 'idle'
  } catch (error) {
    if (error instanceof RpcError && error.code === 'query.cancelled') {
      phase.value = 'idle'
      return
    }
    failure.value = error instanceof RpcError ? rpcErrorMessage(error) : String(error)
    phase.value = 'idle'
  }
}

async function stop(): Promise<void> {
  // One cancel request at a time; a failed one just re-enables the
  // button — the retry is the next click (the verb is idempotent).
  if (phase.value !== 'running' || cancelInFlight.value) return
  cancelInFlight.value = true
  try {
    await cancelQuery(exportId.value)
  } catch {
    // The footer only moves on the export's own settle.
  } finally {
    cancelInFlight.value = false
  }
}
</script>

<template>
  <!-- The run blocks closing — the server stream would keep going
       unseen (the lease still stops when the page dies). -->
  <UiWindow
    :title="t('export.title')"
    class="h-[24rem] w-[32rem]"
    :closable="phase !== 'running'"
    @close="emit('close')"
  >
    <!-- The window is a fixed frame: the whole body above the footer
         owns the overflow (slack when short, a scrollbar when the form
         spills) and the footer never moves. Rows that can outgrow the
         frame truncate or scroll inside it. -->
    <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
      <div class="flex shrink-0 flex-col gap-1">
        <p class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground/60">
          {{ t('export.format') }}
        </p>
        <!-- No field label on the axis: the section title already
             names it, and the control keeps the form rows'
             control-column alignment. -->
        <UiFormField label="">
          <UiSegmented v-model="format" :options="formatOptions" wrap />
        </UiFormField>
        <div v-if="format === 'csv'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.delimiter')">
            <UiSegmented v-model="delimiter" :options="delimiterOptions" />
          </UiFormField>
          <UiFormField :label="t('export.nullLiteral')">
            <UiSegmented v-model="nullLiteral" :options="nullOptions" />
          </UiFormField>
          <UiFormField label="">
            <div class="flex flex-wrap gap-x-4 gap-y-1">
              <UiCheckbox v-model="header">{{ t('export.header') }}</UiCheckbox>
              <UiCheckbox v-model="bom">{{ t('export.bom') }}</UiCheckbox>
              <UiCheckbox v-model="formulaGuard">{{ t('export.formulaGuard') }}</UiCheckbox>
            </div>
          </UiFormField>
        </div>
        <div v-else-if="format === 'json'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.records')">
            <UiSegmented v-model="records" :options="recordsOptions" />
          </UiFormField>
        </div>
        <div v-else-if="format === 'xlsx'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.cellType')">
            <UiSegmented v-model="cellType" :options="cellTypeOptions" />
          </UiFormField>
        </div>
        <div v-else-if="format === 'sql'" class="flex shrink-0 flex-col gap-1">
          <UiFormField :label="t('export.insertVerb')">
            <UiSegmented v-model="insertVerb" :options="insertVerbOptions" />
          </UiFormField>
          <UiFormField :label="t('export.batchRows')">
            <div class="w-16">
              <UiInput v-model="batchRowsText" placeholder="100" />
            </div>
          </UiFormField>
          <UiFormField label="">
            <UiCheckbox v-model="ddl">{{ t('export.ddl') }}</UiCheckbox>
          </UiFormField>
        </div>
      </div>
    </div>

    <div class="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
      <div class="flex h-28 flex-col justify-end gap-2">
        <template v-if="phase === 'idle'">
          <div
            v-if="failure"
            class="flex h-7 items-center gap-2 rounded border border-border px-2"
          >
            <TriangleAlert class="size-3 shrink-0 text-error-text" />
            <span class="truncate text-2xs text-error-text">
              {{ t('export.failed', { message: failure }) }}
            </span>
          </div>
          <div
            v-else-if="success"
            class="flex h-7 items-center gap-2 rounded border border-border px-2"
          >
            <Check class="size-3 shrink-0 text-success-text" />
            <span class="truncate text-xs text-foreground">
              {{ t('export.done', { count: doneCount, path: donePath }) }}
            </span>
          </div>
          <template v-if="desktop">
            <UiFileInput
              :name="fileBase"
              :dir="dir"
              editable
              :suffix="'.' + format"
              :action-label="t('export.change')"
              @change="changeDir"
              @update:name="onNameInput"
            />
            <div class="flex shrink-0 justify-end gap-2">
              <UiButton variant="ghost" size="sm" @click="emit('close')">
                {{ t('export.cancel') }}
              </UiButton>
              <UiButton variant="primary" size="sm" :disabled="!dir || !fileBase" @click="run">
                {{ t('export.run') }}
              </UiButton>
            </div>
          </template>
          <template v-else>
            <!-- No directory step in the browser: the name row ships
                 pre-filled and editable, the run hands it to the
                 download manager as the attachment name. -->
            <UiFileInput
              :name="fileBase"
              editable
              :suffix="'.' + format"
              @update:name="onNameInput"
            />
            <div class="flex shrink-0 justify-end gap-2">
              <UiButton variant="ghost" size="sm" @click="emit('close')">
                {{ t('export.cancel') }}
              </UiButton>
              <UiButton variant="primary" size="sm" :disabled="!fileBase" @click="run">
                {{ t('export.run') }}
              </UiButton>
            </div>
          </template>
        </template>
        <template v-else-if="phase === 'running'">
          <div class="flex h-7 items-center gap-2">
            <Loader2 class="size-3 shrink-0 animate-spin text-muted-foreground" />
            <span class="text-xs text-muted-foreground">{{ t('export.exporting') }}</span>
            <UiButton
              variant="default"
              size="sm"
              class="ml-auto h-6"
              :disabled="cancelInFlight"
              @click="stop"
            >
              <CircleStop class="size-3" />
              {{ t('export.stop') }}
            </UiButton>
          </div>
        </template>
      </div>
    </div>
  </UiWindow>
</template>
