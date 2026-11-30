<script setup lang="ts">
/**
 * Dev-only interaction probe (#/dev/grid): a real grid over mock
 * data, with the component's live state (focus / edit session /
 * selection / drag) mirrored beside it and the emitted events logged
 * below. Built to reproduce and verify cell-interaction behavior with
 * real browser events — no jsdom stubs in the loop. The loaded-at
 * stamp at the top answers "is this page running the code I just
 * wrote" before anything else.
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import Grid from '@/components/grid/Grid.vue'
import { useGridInstance } from '@/components/grid/controller'
import { cellSet, cellSetAdd, cellSetClone, type CellSet } from '@/components/grid/cellSelection'
import type { ResultColumn } from '@/api/query'

const loadedAt = new Date().toLocaleTimeString()
const grid = useTemplateRef<InstanceType<typeof Grid>>('grid')

// Raw DOM event stream: which mouse/drag events actually reach the
// document and in what order — a swallowed mouseup (native text drag)
// or a surprise selectstart shows itself here, one reproduction away.
const RAW_EVENTS = ['mousedown', 'mouseup', 'click', 'dblclick', 'dragstart', 'dragend', 'selectstart'] as const

function describeTarget(target: EventTarget | null): string {
  const el = target instanceof Element ? target : null
  const cell = el?.closest('[data-cell]')
  if (cell) return `cell ${cell.getAttribute('data-cell')}${el === cell ? '' : ` ${el?.tagName.toLowerCase()}`}`
  return el ? el.tagName.toLowerCase() : '?'
}

function onRawEvent(event: Event): void {
  log(`${event.type} · ${describeTarget(event.target)}`)
}

onMounted(() => {
  for (const name of RAW_EVENTS) document.addEventListener(name, onRawEvent, true)
})
onBeforeUnmount(() => {
  for (const name of RAW_EVENTS) document.removeEventListener(name, onRawEvent, true)
})

const columns: ResultColumn[] = [
  { name: 'id', type: 'INT', nullable: false },
  { name: 'name', type: 'VARCHAR', nullable: true },
  { name: 'note', type: 'TEXT', nullable: true },
  { name: 'qty', type: 'INT', nullable: true },
  { name: 'sku', type: 'VARCHAR', nullable: false },
]

// NULL, empty string, long text and plain values mixed on purpose —
// the styles and the edit session differ across them.
const rows = ref(
  Array.from({ length: 60 }, (_, i) => {
    const row = [
      i + 1,
      `row-${i + 1}`,
      i % 7 === 0 ? null : i % 7 === 1 ? '' : `note ${i + 1}`,
      i % 3 === 0 ? null : (i + 1) * 10,
      `SKU-${String(i + 1).padStart(4, '0')}`,
    ]
    return row
  }),
)

const changedCells = ref<CellSet>(cellSet())

// Frozen-pane control: the pane's geometry (sticky pinning, occluded
// window, selection twin) is testable without a database. The slider
// pins the leading columns by name — enough to exercise the pane.
const pinCount = ref(1)
const pinned = computed(() => columns.slice(0, pinCount.value).map((column) => column.name))

// Exercises the header's second line (type · comment) like a metadata grid.
const columnComments: Record<string, string> = {
  id: 'primary identifier',
  note: 'free-form text that runs long enough to hit the truncation',
}

function onCellEdit(payload: { row: number; column: string; text: string }): void {
  const index = columns.findIndex((column) => column.name === payload.column)
  if (index >= 0) {
    // Mirror the edit into the mock data so the grid feedback loop
    // (value, changed ring) behaves like the real host.
    const next = [...rows.value[payload.row]]
    next[index] = payload.text === '' ? null : payload.text
    rows.value[payload.row] = next
    changedCells.value = cellSetClone(changedCells.value)
    cellSetAdd(changedCells.value, payload.row, index)
  }
  log(`cellEdit ${payload.row},${payload.column} = ${JSON.stringify(payload.text)}`)
}

const gridInstance = useGridInstance({
  engine: () => grid.value,
  props: () => ({
    rows: rows.value,
    columns,
    editable: true,
    primaryKeys: ['id'],
  }),
  events: {
    cellEdit: onCellEdit,
    cellFocus: (cell) => log(`cellFocus ${cell ? cell.row + ',' + cell.column : 'null'}`),
    rowDelete: ({ row }) => log(`rowDelete ${row}`),
  },
})

interface LogEntry {
  t: string
  text: string
}
const events = ref<LogEntry[]>([])

function log(text: string): void {
  events.value.unshift({ t: new Date().toLocaleTimeString(), text })
  if (events.value.length > 40) events.value.pop()
}

function fmt(cell: { row: number; column?: number; slot?: number } | null): string {
  if (!cell) return '—'
  const column = cell.column ?? cell.slot
  return `${cell.row},${column ?? '—'}`
}

const debug = computed(() => grid.value?.debugState ?? null)

const range = computed(() => {
  const size = debug.value?.selectedCellsSize ?? 0
  if (size === 0) return '—'
  return `${size} cells`
})

const state = computed(() => [
  ['focused', fmt(grid.value?.focusedCell ?? null)],
  ['editing', String(!!debug.value?.editing)],
  ['composing (IME)', String(!!debug.value?.composing)],
  ['draft', JSON.stringify(debug.value?.editDraft ?? '')],
  ['selection anchor', fmt(debug.value?.selectionAnchor ?? null)],
  ['selection range', range.value],
  ['drag armed', String(!!debug.value?.dragArmed)],
  ['drag started', String(!!debug.value?.dragStarted)],
  ['selected column', String(grid.value?.selectedColumn ?? '—')],
])
</script>

<template>
  <div class="flex h-screen bg-background text-foreground">
    <div class="flex min-w-0 flex-1 flex-col">
      <div class="flex h-8 shrink-0 items-center gap-3 border-b border-border px-3 text-2xs">
        <span class="font-semibold">grid probe</span>
        <span class="text-muted-foreground">
          loaded at {{ loadedAt }} — older than your last edit means a stale page
        </span>
        <label class="ml-auto flex items-center gap-1.5">
          pinned columns
          <input
            type="range"
            min="0"
            :max="columns.length"
            v-model.number="pinCount"
            class="w-24 accent-[var(--primary)]"
          />
          <span class="w-3 font-mono">{{ pinCount }}</span>
        </label>
      </div>
      <Grid
        ref="grid"
        class="flex-1"
        :instance="gridInstance"
        :columns="columns"
        :rows="rows"
        :changed-cells="changedCells"
        :column-comments="columnComments"
        :pinned-columns="pinned"
      />
    </div>
    <aside class="flex w-72 shrink-0 flex-col border-l border-border">
      <div class="border-b border-border p-2">
        <p class="mb-1.5 text-2xs font-semibold">live state</p>
        <dl class="space-y-1 font-mono text-data">
          <div v-for="[label, value] in state" :key="label" class="flex justify-between gap-2">
            <dt class="text-muted-foreground">{{ label }}</dt>
            <dd class="truncate">{{ value }}</dd>
          </div>
        </dl>
      </div>
      <div class="flex min-h-0 flex-1 flex-col p-2">
        <p class="mb-1.5 text-2xs font-semibold">events (latest first)</p>
        <div class="min-h-0 flex-1 overflow-auto font-mono text-3xs">
          <p v-for="(entry, index) in events" :key="events.length - index" class="truncate">
            <span class="text-muted-foreground">{{ entry.t }}</span>
            {{ entry.text }}
          </p>
          <p v-if="events.length === 0" class="text-muted-foreground">—</p>
        </div>
      </div>
    </aside>
  </div>
</template>
