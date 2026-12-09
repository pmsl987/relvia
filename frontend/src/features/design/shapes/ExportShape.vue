<script setup lang="ts">
/**
 * The export window's proposal page: the full form at real size over a
 * mock table — the format axis with its encoding options, a
 * preview running the real encoders, and the footer owning the
 * execution states (idle / running / done; failed is drawn statically
 * beside the window — the mock has no failure trigger) behind an
 * in-page mock runner. The scope is fixed: all matching rows of the
 * current
 * filter, all columns — row and column projection belongs to the
 * query page. The hosts (table tab, schema tree) review the form here
 * before their wiring.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { Check, CircleStop, Loader2, TriangleAlert } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'
import UiFileInput from '@/components/ui/UiFileInput.vue'
import UiFormField from '@/components/ui/UiFormField.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { SegmentedOption } from '@/components/ui/UiSegmented.vue'
import UiWindow from '@/components/ui/UiWindow.vue'
import { toCsv, toJsonRecords, type NullLiteral } from '@/lib/exportData'

// ---- the mock table: every preview-visible encoding case in six rows
// (NULL, empty string, formula prefixes, separator, quote, newline,
// negative number, a binary-ish payload column).
const ALL_COLUMNS = ['id', 'name', 'note', 'amount', 'payload']
const SAMPLE_ROWS: unknown[][] = [
  [1, 'alpha', null, -5, '00ff'],
  [2, '', 'a,b', 0, '10ce'],
  [3, '=SUM(A1)', 'he said "hi"', 19.99, '7f01'],
  [4, 'line1\nline2', null, null, 'dead'],
  [5, '+cmd', '@ref', 1500, 'beef'],
  [6, 'delta', 'plain', 42, '0a1b'],
]

// The export scope is fixed — all matching rows of the current filter,
// all columns; no total is ever fetched (no COUNT anywhere). The done
// state's row count is the export call's own return, which the mock
// pre-plays.
const ALL_ROWS_COUNT = 12348

const open = ref(true)
const format = ref('csv')
const delimiter = ref(',')
const nullLiteral = ref<NullLiteral>('\\N')
const header = ref(true)
const bom = ref(true)
const formulaGuard = ref(true)
// The json record shape: one axis over the two spellings, selected
// segment = current value (no default annotation needed).
const records = ref<'compact' | 'indented'>('compact')

// The full export set, every type visible; csv and json are live,
// xlsx and sql sit greyed out marked planned until their writers land.
const FORMAT_OPTIONS: SegmentedOption[] = [
  { value: 'csv', label: 'csv' },
  { value: 'json', label: 'json' },
  { value: 'xlsx', label: 'xlsx', disabled: true, hint: 'planned' },
  { value: 'sql', label: 'sql', disabled: true, hint: 'planned' },
]
const DELIMITER_OPTIONS: SegmentedOption[] = [
  { value: ',', label: 'comma' },
  { value: ';', label: 'semicolon' },
  { value: '\t', label: 'tab' },
]
const NULL_OPTIONS: SegmentedOption[] = [
  { value: '\\N', label: '\\N' },
  { value: 'NULL', label: 'NULL' },
  { value: 'EMPTY', label: 'empty field' },
]
const RECORDS_OPTIONS: SegmentedOption[] = [
  { value: 'compact', label: 'compact' },
  { value: 'indented', label: 'indented' },
]

// The preview is a slice of the artifact: the same encoders the run
// uses, over the sample rows — always all columns.
const previewRows = SAMPLE_ROWS.slice(0, 3)
const preview = computed(() => {
  if (format.value === 'csv') {
    return toCsv(ALL_COLUMNS, previewRows, {
      delimiter: delimiter.value,
      nullLiteral: nullLiteral.value,
      formulaGuard: formulaGuard.value,
      bom: bom.value,
      header: header.value,
    })
  }
  if (format.value === 'json') {
    return toJsonRecords(ALL_COLUMNS, previewRows, { indent: records.value === 'indented' })
  }
  return ''
})
// The note speaks only when there is a real sample to describe; the
// placeholder box is the single voice for the other formats.
const previewNote = computed(() => {
  if (format.value !== 'csv' && format.value !== 'json') return ''
  return `Sampled from the first ${previewRows.length} rows`
})

// ---- the execution states, driven by an in-page mock runner: 2.4s to
// done. Stop clears both clocks — a stopped run never lands. Closing
// mid-run cancels — the same contract the wired host will keep (the
// partial file is deleted).
type Phase = 'idle' | 'running' | 'done'
const phase = ref<Phase>('idle')
const elapsedMs = ref(0)
// The mock run's length; the rows-written count derives from it.
const RUN_MS = 2400
let timer: ReturnType<typeof setInterval> | null = null
let finishTimer: ReturnType<typeof setTimeout> | null = null

function stop(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (finishTimer) {
    clearTimeout(finishTimer)
    finishTimer = null
  }
  phase.value = 'idle'
}

function run(): void {
  if (phase.value === 'running') return
  phase.value = 'running'
  elapsedMs.value = 0
  timer = setInterval(() => {
    elapsedMs.value += 100
  }, 100)
  finishTimer = setTimeout(() => {
    stop()
    phase.value = 'done'
  }, RUN_MS)
}

function onWindowClose(): void {
  stop()
  open.value = false
}

// The file base is edited in place (UiFileInput editable); the
// extension always follows the format — the caller sanitizes the
// path separators out of the base.
const fileBase = ref('demo_users_20261209_153000')
const fileName = computed(() => `${fileBase.value}.${format.value}`)
function onNameInput(value: string): void {
  fileBase.value = value.replace(/[/\\:*?"<>|]/g, '')
}
// The destination row is UiFileInput; Change… cycles demo directories
// on this page — the wired product opens the Wails native save dialog
// instead (an OS window — outside the design.md ban, which covers
// webview-drawn controls). The import source is the component's
// second consumer.
const DEMO_DIRS = ['D:\\data', 'C:\\Users\\demo\\Documents', 'D:\\reports\\2026']
const dirIndex = ref(0)
const dir = computed(() => DEMO_DIRS[dirIndex.value % DEMO_DIRS.length])
function changeTarget(): void {
  dirIndex.value++
}
const runCount = ALL_ROWS_COUNT
// The progress row reports the rows written alone (no total); the mock
// derives the count from the run clock — the wired window polls
// export_progress every 500ms.
const rowsWritten = computed(() =>
  Math.min(runCount, Math.round((elapsedMs.value / RUN_MS) * runCount)),
)

// Enter runs (or closes a done run) — focused buttons keep their own
// Enter, so the handler steps aside for them.
function onEnter(event: KeyboardEvent): void {
  if ((event.target as HTMLElement).closest('button, a, input')) return
  event.preventDefault()
  if (phase.value === 'done') onWindowClose()
  else run()
}

onBeforeUnmount(stop)

const notes = [
  'One screen, two sections top-down (format → preview) and the footer owning the run — no wizard: format is the only must-choose; the encoding options sit in plain sight',
  'The window geometry is content-independent: the whole body above the footer owns the overflow — slack when short, a scrollbar when the form spills; the footer (file target and actions) never moves; the width is a fixed frame (the file row plus slack), never recomputed from content',
  'Every enumeration is a segmented control with all options visible at once — one row holds about three, longer sets wrap (the format axis grows); dropdowns only for open-ended sets',
  'The format axis lists the export set (csv json xlsx sql); unwritten formats sit greyed out marked planned and unlock in place as their writers land — the shell, the suffix, and the per-format option slot are already in place',
  'The preview calls the real encoders — it is a slice of the artifact, recomputed on every option change with zero requests, and stays open on the form',
  'The export scope is fixed — all matching rows of the current filter, all columns; row and column projection belongs to the query page',
  'The progress row reports the rows written alone — no total anywhere, no COUNT; the done state\'s row count is the export call\'s own return',
  'The destination row is UiFileInput — file name, directory, and the change action; the wired product opens the Wails native save dialog (an OS window, outside the webview-drawn-controls ban); the import source is its second consumer',
  'Closing mid-run cancels and the partial file is deleted; Stop keeps the window in the idle state for a retry',
]
</script>

<template>
  <DocShell
    name="Export window"
    purpose="One screen from filter to artifact: the format and its encoding options, a live preview over the real encoders, and a footer that owns execution — the scope is fixed (all matching rows, all columns)."
  >
    <DocSection title="Live demo">
      <div class="flex items-center gap-4">
        <UiButton v-if="!open" variant="default" size="sm" @click="open = true">
          open export window
        </UiButton>
      </div>
      <template #notes>
        The window renders open for review; closing it leaves the host
        row above as the reopen entry, the way the toolbar button will.
      </template>
    </DocSection>

    <DocSection title="States">
      <div class="flex max-w-2xl flex-col gap-2">
        <div class="flex h-7 items-center gap-2 rounded border border-border px-2">
          <Loader2 class="size-3 shrink-0 animate-spin text-muted-foreground" />
          <span class="text-xs text-muted-foreground">Exporting · 6,174 rows</span>
          <UiButton variant="default" size="sm" class="ml-auto h-6">
            <CircleStop class="size-3" />
            Stop
          </UiButton>
        </div>
        <div class="flex h-7 items-center gap-2 rounded border border-border px-2">
          <Check class="size-3 shrink-0 text-success-text" />
          <span class="truncate text-xs text-foreground">
            Exported 12,348 rows → D:\data\demo_users_20261209_153000.csv
          </span>
        </div>
        <div class="flex h-7 items-center gap-2 rounded border border-border px-2">
          <TriangleAlert class="size-3 shrink-0 text-error-text" />
          <span class="truncate font-mono text-2xs text-error-text">
            Export failed: (1064) You have an error in your SQL syntax
          </span>
        </div>
      </div>
      <template #notes>
        The footer swaps between these rows and the idle destination
        row; the form above never moves.
      </template>
    </DocSection>

    <DocSection title="Rules">
      <ul class="max-w-2xl list-disc space-y-1 pl-4 text-xs text-muted-foreground">
        <li v-for="note in notes" :key="note">{{ note }}</li>
      </ul>
    </DocSection>

    <!-- the proposal itself, real size -->
    <UiWindow v-if="open" title="Export" class="h-[29rem] w-[32rem]" @close="onWindowClose">
      <!-- The window is a fixed frame: 32rem wide — sized so the
           footer's status lines fit (the done state's path line is
           the widest representative content; longer real paths still
           truncate). The whole body above the footer owns the
           overflow — slack when short, a scrollbar when the expanded
           fold spills — and the footer (file target and actions)
           never moves. Rows that can outgrow the frame (the preview
           box, the status rows, the note) truncate, wrap, or scroll
           inside it. -->
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4" @keydown.enter="onEnter">
        <!-- Every direct child is shrink-0: a bounded flex column
             would squash its children before it scrolls — the spill
             must reach the scrollbar, not the layout. -->
        <!-- The format section: the only must-choose axis, with the
             per-format encoding options in plain sight. Overflow
             belongs to the body above, not to this section. -->
        <div class="flex shrink-0 flex-col gap-1">
          <p class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground/60">
            Format
          </p>
          <!-- No field label: the section title already names the axis —
               a label would repeat it, and the control keeps the form
               rows' control-column alignment. -->
          <UiFormField label="">
            <!-- wrap: the axis grows (sql, …) — options flow to
                 further rows instead of hiding in a dropdown -->
            <UiSegmented v-model="format" :options="FORMAT_OPTIONS" wrap />
          </UiFormField>
          <div v-if="format === 'csv'" class="flex shrink-0 flex-col gap-1">
            <UiFormField label="delimiter">
              <UiSegmented v-model="delimiter" :options="DELIMITER_OPTIONS" />
            </UiFormField>
            <UiFormField label="null as">
              <UiSegmented v-model="nullLiteral" :options="NULL_OPTIONS" />
            </UiFormField>
            <UiFormField label="">
              <div class="flex flex-wrap gap-x-4 gap-y-1">
                <UiCheckbox v-model="header">Header line</UiCheckbox>
                <UiCheckbox v-model="bom">UTF-8 BOM</UiCheckbox>
                <UiCheckbox v-model="formulaGuard">Formula guard</UiCheckbox>
              </div>
            </UiFormField>
          </div>
          <div v-else-if="format === 'json'" class="flex shrink-0 flex-col gap-1">
            <UiFormField label="records">
              <UiSegmented v-model="records" :options="RECORDS_OPTIONS" />
            </UiFormField>
          </div>
        </div>

        <!-- The preview section stays open: the encoder output is the
             confidence builder while the options change — the body
             scrolls when the form plus the preview spills. -->
        <div class="flex shrink-0 flex-col gap-1">
          <p class="text-3xs font-semibold uppercase tracking-wide text-muted-foreground/60">
            Preview
          </p>
          <!-- The note keeps its line box when empty: the section's
               height never depends on the format. Row-content step
               (2xs), same as the form rows — the window's only two
               voices are the CAPS section titles and this step. -->
          <p class="truncate text-2xs text-muted-foreground">{{ previewNote }}</p>
          <pre
            class="h-24 select-text overflow-auto whitespace-pre rounded border border-border bg-muted/40 px-2 py-1.5 font-mono text-2xs text-foreground"
          >{{ preview }}</pre>
        </div>
      </div>

      <!-- The footer owns a fixed-height stage, rows bottom-anchored
           (shrink-0: a short stage would squash them instead of
           showing the overflow): the buttons hold their y across
           every phase, and the wired host's failed row lands in the
           space above the file row (drawn statically beside the
           window). -->
      <div class="flex shrink-0 flex-col gap-2 border-t border-border px-4 py-3">
        <div class="flex h-28 flex-col justify-end gap-2">
          <template v-if="phase === 'idle'">
            <UiFileInput
              :name="fileBase"
              :dir="dir"
              editable
              :suffix="'.' + format"
              action-label="Change…"
              @change="changeTarget"
              @update:name="onNameInput"
            />
            <div class="flex shrink-0 justify-end gap-2">
              <UiButton variant="ghost" size="sm" @click="onWindowClose">Cancel</UiButton>
              <UiButton variant="primary" size="sm" @click="run">Export</UiButton>
            </div>
          </template>
          <template v-else-if="phase === 'running'">
            <div class="flex h-7 items-center gap-2">
              <Loader2 class="size-3 shrink-0 animate-spin text-muted-foreground" />
              <span class="text-xs text-muted-foreground">
                Exporting · {{ rowsWritten.toLocaleString() }} rows
              </span>
              <UiButton variant="default" size="sm" class="ml-auto h-6" @click="stop">
                <CircleStop class="size-3" />
                Stop
              </UiButton>
            </div>
          </template>
          <template v-else>
            <div class="flex h-7 items-center gap-2">
              <Check class="size-3 shrink-0 text-success-text" />
              <span class="truncate text-xs text-foreground">
                Exported {{ runCount.toLocaleString() }} rows → {{ dir }}\{{ fileName }}
              </span>
              <UiButton variant="default" size="sm" class="ml-auto h-6" @click="onWindowClose">
                Close
              </UiButton>
            </div>
          </template>
        </div>
      </div>
    </UiWindow>
  </DocShell>
</template>
