<script setup lang="ts">
/**
 * One table card. Both sides of the authoring gesture show [1]/[N] buttons.
 * Source: toggleable. Target: clicking a value fires the relation;
 * a short timer auto-fires with default "1" if user doesn't choose.
 */
import { computed, onUnmounted, ref, watchEffect } from 'vue'
import { ChevronDown, ChevronRight, KeyRound } from 'lucide-vue-next'
import { erColumnData, erExpandedTables, visibleColumnsOf } from './erNodeData'
import { useErAuthoring } from './erAuthoring'
import type { MetaTable } from './relationTypes'

const props = defineProps<{ node: { getData: () => unknown } }>()

const { source, target, clickColumn, setSourceCardinality, chooseTargetCardinality, autoCommit } =
  useErAuthoring()

const table = ref<MetaTable | null>(null)
watchEffect(() => {
  table.value = props.node.getData() as MetaTable
})

const connectedColumns = computed(() => erColumnData[table.value?.name ?? ''] ?? [])
const isExpanded = computed(() => erExpandedTables.has(table.value?.name ?? ''))

const displayColumns = computed(() => {
  if (!table.value) return []
  return visibleColumnsOf(table.value, connectedColumns.value, isExpanded.value)
})

const hiddenCount = computed(() => {
  if (!table.value || isExpanded.value) return 0
  return table.value.columns.length - displayColumns.value.length
})

const sourceColumn = computed(() => {
  if (!source.value || source.value.table !== table.value?.name) return null
  return source.value.column
})
const sourceCard = computed(() => source.value?.cardinality ?? '1')

const targetColumn = computed(() => {
  if (!target.value || target.value.table !== table.value?.name) return null
  return target.value.column
})

// Auto-commit when target appears but user doesn't choose (non-blocking).
let autoFireTimer = 0
watchEffect(() => {
  clearTimeout(autoFireTimer)
  if (target.value) {
    autoFireTimer = window.setTimeout(() => autoCommit(), 2000)
  }
})
onUnmounted(() => clearTimeout(autoFireTimer))

function toggleExpand(): void {
  const name = table.value?.name
  if (!name) return
  if (erExpandedTables.has(name)) erExpandedTables.delete(name)
  else erExpandedTables.add(name)
}

const CARD_ON = 'border-primary bg-primary text-primary-foreground'
const CARD_OFF = 'border-primary/50 bg-card text-primary hover:bg-primary hover:text-primary-foreground'
</script>

<template>
  <div v-if="table" class="w-48 overflow-hidden rounded-md border border-border bg-card text-[11px] shadow-1">
    <div class="flex h-7 items-center gap-1 border-b border-border bg-muted/60 px-2 font-mono font-medium">
      <span class="truncate">{{ table.name }}</span>
      <span class="ml-auto shrink-0 text-[9px] text-muted-foreground">{{ table.columns.length }}</span>
    </div>

    <div
      v-for="column in displayColumns"
      :key="column.name"
      class="flex cursor-pointer items-center gap-1 px-2 py-0.5 font-mono hover:bg-accent/40"
      :class="[
        column.role !== 'other' ? 'bg-primary/15' : '',
        sourceColumn === column.name || targetColumn === column.name
          ? 'bg-primary/25 outline outline-1 outline-primary'
          : '',
      ]"
      @click="clickColumn(table.name, column.name)"
    >
      <span v-if="column.role === 'connected'" class="size-1 shrink-0 rounded-full bg-primary" />
      <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
      <KeyRound v-if="column.is_primary" class="size-2.5 shrink-0 text-primary" />

      <!-- Source row: toggleable cardinality -->
      <span v-if="sourceColumn === column.name && !targetColumn" class="ml-auto flex shrink-0 gap-0.5">
        <button class="cursor-pointer rounded border px-1 text-[9px] font-semibold leading-4" :class="sourceCard === '1' ? CARD_ON : CARD_OFF" @click.stop="setSourceCardinality('1')">1</button>
        <button class="cursor-pointer rounded border px-1 text-[9px] font-semibold leading-4" :class="sourceCard === 'N' ? CARD_ON : CARD_OFF" @click.stop="setSourceCardinality('N')">N</button>
      </span>

      <!-- Source row: locked badge while target is active -->
      <span v-else-if="sourceColumn === column.name && targetColumn" class="ml-auto shrink-0">
        <span class="rounded bg-primary px-1 text-[9px] font-semibold leading-4 text-primary-foreground">{{ sourceCard }}</span>
      </span>

      <!-- Target row: chooser — click fires, timer auto-fires "1" -->
      <span v-if="targetColumn === column.name" class="ml-auto flex shrink-0 gap-0.5">
        <button class="cursor-pointer rounded border px-1 text-[9px] font-semibold leading-4" :class="CARD_OFF" @click.stop="chooseTargetCardinality('1')">1</button>
        <button class="cursor-pointer rounded border px-1 text-[9px] font-semibold leading-4" :class="CARD_OFF" @click.stop="chooseTargetCardinality('N')">N</button>
      </span>
    </div>

    <button
      v-if="hiddenCount > 0 || isExpanded"
      class="flex w-full cursor-pointer items-center gap-1 border-t border-border/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent/40"
      @click="toggleExpand"
    >
      <ChevronRight v-if="!isExpanded" class="size-2.5" />
      <ChevronDown v-else class="size-2.5" />
      {{ isExpanded ? 'collapse' : `+${hiddenCount} more` }}
    </button>
  </div>
</template>
