<script setup lang="ts">
/**
 * Virtualized data grid: rows windowed by the viewport, header synced to
 * horizontal scroll. Dense by design (28px rows, mono cells, NULL in
 * italic gray) — the frozen design language for data surfaces.
 */
import { computed, ref } from 'vue'
import { useVirtualizer } from '@tanstack/vue-virtual'
import type { ResultColumn } from '@/features/workspace/tableQuery'

const props = defineProps<{
  columns: ResultColumn[]
  rows: unknown[][]
  primaryKey?: string
}>()

const ROW_HEIGHT = 28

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

/** Column width by data type: text wide, numbers narrow. */
function columnWidth(column: ResultColumn): number {
  const type = column.type.toUpperCase()
  if (type.includes('CHAR') || type.includes('TEXT') || type.includes('JSON')) return 200
  if (type.includes('DATETIME') || type.includes('TIMESTAMP')) return 165
  if (type.includes('DATE')) return 110
  if (type === 'BIGINT' || type.includes('DECIMAL')) return 130
  return 100
}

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
  if (value === '') return "''"
  return String(value)
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
    <!-- header (synced to body horizontal scroll) -->
    <div class="overflow-hidden border-b border-border bg-muted/50">
      <div ref="header" class="flex w-max font-mono text-[11px] leading-7">
        <div
          v-for="column in columns"
          :key="column.name"
          class="shrink-0 truncate px-2 font-semibold"
          :style="{ width: columnWidth(column) + 'px' }"
        >
          {{ column.name }}
          <span
            v-if="column.name === primaryKey"
            class="ml-0.5 rounded bg-primary/15 px-1 text-[9px] font-semibold text-primary"
          >
            PK
          </span>
        </div>
      </div>
    </div>

    <!-- body -->
    <div ref="viewport" class="selectable flex-1 overflow-auto" @scroll.passive="onScroll">
      <div :style="{ height: virtualizer.getTotalSize() + 'px', position: 'relative' }">
        <div
          v-for="virtualRow in virtualizer.getVirtualItems()"
          :key="virtualRow.index"
          class="absolute left-0 top-0 flex w-max font-mono text-[11px] hover:bg-accent/40"
          :style="{ transform: `translateY(${virtualRow.start}px)`, height: ROW_HEIGHT + 'px' }"
        >
          <div
            v-for="(column, columnIndex) in columns"
            :key="column.name"
            class="flex shrink-0 items-center truncate border-l border-border/40 px-2 first:border-l-0"
            :style="{ width: columnWidth(column) + 'px' }"
            :class="isNullish(rows[virtualRow.index][columnIndex]) ? 'text-muted-foreground/60 italic' : ''"
          >
            {{ display(rows[virtualRow.index][columnIndex]) }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
