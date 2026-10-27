<script setup lang="ts">
/**
 * Virtualized data grid: rows windowed by the viewport, header synced to
 * horizontal scroll. Dense by design (28px rows, mono cells, NULL in
 * italic gray) — the frozen design language for data surfaces. Column
 * widths default to a type heuristic; dragging a header cell's right
 * edge overrides it (double-click the edge to reset).
 */
import { computed, onActivated, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useVirtualizer } from '@tanstack/vue-virtual'
import type { ResultColumn } from '@/features/workspace/tableQuery'

const { t } = useI18n()

const props = defineProps<{
  columns: ResultColumn[]
  rows: unknown[][]
  primaryKey?: string
  /** Columns that are relation endpoints (FK-style cells). */
  fkColumns?: string[]
  /** Rows matching the cross-table selection (relation-linked). */
  matchedRowIndexes?: number[]
  /** The row that IS the selection source (same tab). */
  selectedRowIndex?: number | null
}>()

const emit = defineEmits<{
  rowClick: [row: unknown[], index: number]
  endpointMenu: [payload: { column: string; value: unknown; rowIndex: number; event: MouseEvent }]
}>()

const ROW_HEIGHT = 28
const matchedSet = computed(() => new Set(props.matchedRowIndexes ?? []))
const fkSet = computed(() => new Set(props.fkColumns ?? []))

/** A cell whose column participates in a relation: right-click opens the
 *  jump menu (prototype's pk-relation-menu, generalized to any endpoint
 *  column). */
function onCellContext(
  event: MouseEvent,
  column: string,
  value: unknown,
  rowIndex: number,
): void {
  if (column !== props.primaryKey && !fkSet.value.has(column)) return
  emit('endpointMenu', { column, value, rowIndex, event })
}
/** Center the first matching row (prototype scrollIntoView). */
function scrollToFirstMatch(): void {
  const first = props.matchedRowIndexes?.[0]
  if (first !== undefined) virtualizer.value?.scrollToIndex(first, { align: 'center' })
}

// Live case: matches appear while this tab is visible.
watch(
  () => props.matchedRowIndexes,
  (matched, previous) => {
    if (matched && matched.length > 0 && (previous?.length ?? 0) === 0) {
      scrollToFirstMatch()
    }
  },
)

// Cached case: a jump while this tab was detached scrolled a detached
// DOM node (no-op); re-scroll when the tab becomes visible again.
onActivated(scrollToFirstMatch)

const MIN_COLUMN_WIDTH = 60

const viewport = ref<HTMLElement | null>(null)
const header = ref<HTMLElement | null>(null)

// Computed options: the row count changes with every page load, and the
// adapter only re-syncs when the options are reactive.
const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.rows.length,
    getScrollElement: () => viewport.value,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })),
)

/** Manual width overrides per column name, set by header-edge drags. */
const widthOverrides = ref<Record<string, number>>({})

/** Column width by data type: text wide, numbers narrow. */
function columnWidth(column: ResultColumn): number {
  const type = column.type.toUpperCase()
  if (type.includes('CHAR') || type.includes('TEXT') || type.includes('JSON')) return 200
  if (type.includes('DATETIME') || type.includes('TIMESTAMP')) return 165
  if (type.includes('DATE')) return 110
  if (type === 'BIGINT' || type.includes('DECIMAL')) return 130
  return 100
}

function effectiveWidth(column: ResultColumn): number {
  return widthOverrides.value[column.name] ?? columnWidth(column)
}

// Column resize drag. The body cursor is locked for the drag — see the
// WebView2 cursor workaround in App.vue, which skips flips while locked.
let resizeColumnName = ''
let resizeStartX = 0
let resizeStartWidth = 0

function beginResize(column: ResultColumn, event: MouseEvent): void {
  event.preventDefault()
  resizeColumnName = column.name
  resizeStartX = event.clientX
  resizeStartWidth = effectiveWidth(column)
  document.body.dataset.cursorLock = '1'
  document.body.style.cursor = 'col-resize'
  document.addEventListener('mousemove', onResizeMove)
  document.addEventListener('mouseup', endResize)
}

function onResizeMove(event: MouseEvent): void {
  if (!resizeColumnName) return
  widthOverrides.value[resizeColumnName] = Math.max(
    MIN_COLUMN_WIDTH,
    resizeStartWidth + event.clientX - resizeStartX,
  )
}

function endResize(): void {
  resizeColumnName = ''
  delete document.body.dataset.cursorLock
  document.body.style.cursor = ''
  document.removeEventListener('mousemove', onResizeMove)
  document.removeEventListener('mouseup', endResize)
}

function resetWidth(column: ResultColumn): void {
  delete widthOverrides.value[column.name]
}

onBeforeUnmount(endResize)

function onScroll(): void {
  if (header.value && viewport.value) {
    header.value.style.transform = `translateX(${-viewport.value.scrollLeft}px)`
  }
}

function isNullish(value: unknown): boolean {
  return value === null || value === undefined
}

function display(value: unknown): string {
  if (isNullish(value)) return 'NULL'
  if (value === '') return ''
  return String(value)
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
    <!-- header (synced to body horizontal scroll) -->
    <div class="overflow-hidden border-b border-border bg-muted/50">
      <div ref="header" class="flex w-max font-mono text-xs font-bold leading-7 text-foreground">
        <div
          v-for="column in columns"
          :key="column.name"
          class="relative shrink-0 truncate px-2 font-semibold"
          :style="{ width: effectiveWidth(column) + 'px' }"
        >
          {{ column.name }}
          <span
            v-if="column.name === primaryKey"
            class="ml-0.5 rounded bg-primary/15 px-1 text-[9px] font-semibold text-primary"
          >
            PK
          </span>
          <!-- resize handle: drag to override, double-click to reset -->
          <span
            class="absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize hover:bg-primary/50"
            @mousedown="beginResize(column, $event)"
            @dblclick.stop="resetWidth(column)"
          />
        </div>
      </div>
    </div>

    <!-- body -->
    <div ref="viewport" class="selectable flex-1 overflow-auto" @scroll.passive="onScroll">
      <!-- explicit empty state: loaded-and-empty must read differently
           from still-loading (spinner) and from real NULL cells -->
      <div
        v-if="rows.length === 0"
        class="flex h-full items-center justify-center text-[11px] text-muted-foreground"
      >
        {{ t('workspace.noRows') }}
      </div>
      <div v-else :style="{ height: virtualizer.getTotalSize() + 'px', position: 'relative' }">
        <div
          v-for="virtualRow in virtualizer.getVirtualItems()"
          :key="virtualRow.index"
          class="absolute left-0 top-0 flex w-max cursor-pointer font-mono text-[11px] hover:bg-accent/40"
          :style="{ transform: `translateY(${virtualRow.start}px)`, height: ROW_HEIGHT + 'px' }"
          :class="[
            selectedRowIndex === virtualRow.index
              ? 'bg-primary/20 outline outline-1 outline-primary'
              : '',
            matchedSet.has(virtualRow.index) ? 'bg-primary/10' : '',
          ]"
          @click="emit('rowClick', rows[virtualRow.index], virtualRow.index)"
        >
          <div
            v-for="(column, columnIndex) in columns"
            :key="column.name"
            class="flex shrink-0 items-center truncate border-l border-border/40 px-2 first:border-l-0"
            :style="{ width: effectiveWidth(column) + 'px' }"
            :class="[
              isNullish(rows[virtualRow.index][columnIndex]) ? 'text-muted-foreground/60 italic' : '',
              column.name === primaryKey
                ? 'font-semibold underline decoration-dotted underline-offset-2'
                : '',
              fkSet.has(column.name)
                ? 'text-primary underline decoration-dashed underline-offset-2'
                : '',
            ]"
            @contextmenu.prevent.stop="
              onCellContext($event, column.name, rows[virtualRow.index][columnIndex], virtualRow.index)
            "
          >
            {{ display(rows[virtualRow.index][columnIndex]) }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
