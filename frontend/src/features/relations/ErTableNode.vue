<script setup lang="ts">
/**
 * One table card on the ER canvas: header + column rows with PK/FK marks.
 * Rendered by X6's vue-shape; data comes from node.getData(). Column rows
 * participate in click-to-connect authoring.
 */
import { computed, ref, watchEffect } from 'vue'
import { KeyRound } from 'lucide-vue-next'
import { useErAuthoring } from './erAuthoring'
import type { MetaTable } from './relationTypes'

const props = defineProps<{ node: { getData: () => unknown } }>()

const { source, clickColumn } = useErAuthoring()

const data = ref<(MetaTable & { fkColumns?: string[] }) | null>(null)
watchEffect(() => {
  const payload = props.node.getData() as MetaTable & { fkColumns?: string[] }
  data.value = payload
})
const table = computed(() => data.value)
const fkColumns = computed(() => data.value?.fkColumns ?? [])
</script>

<template>
  <div v-if="table" class="w-48 overflow-hidden rounded-md border border-border bg-card text-[11px] shadow-1">
    <div class="flex h-7 items-center gap-1 border-b border-border bg-muted/60 px-2 font-mono font-medium">
      <span class="truncate">{{ table.name }}</span>
    </div>
    <div
      v-for="column in table.columns"
      :key="column.name"
      class="flex cursor-pointer items-center gap-1 px-2 py-0.5 font-mono hover:bg-accent/40"
      :class="
        source?.table === table.name && source?.column === column.name
          ? 'bg-primary/10 outline outline-1 outline-primary'
          : ''
      "
      @click="clickColumn(table.name, column.name)"
    >
      <span :class="column.isPrimary ? 'font-semibold' : ''">{{ column.name }}</span>
      <KeyRound v-if="column.isPrimary" class="size-2.5 shrink-0 text-primary" />
      <span
        v-if="fkColumns.includes(column.name)"
        class="rounded bg-info/15 px-1 text-[8px] font-semibold text-info"
      >
        FK
      </span>
    </div>
  </div>
</template>
