<script setup lang="ts">
/**
 * Pagination footer of a table tab: executed-SQL readout (click to
 * copy), row/total/elapsed stats, and page turning. Pure projection of
 * the query result — the host owns loading and re-runs.
 */
import { useI18n } from 'vue-i18n'
import { RotateCw } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import type { QueryResult } from './tableQuery'
import { PAGE_SIZE } from './useTableQuery'

const props = defineProps<{
  result: QueryResult
  loading: boolean
}>()

const emit = defineEmits<{ refresh: []; prev: []; next: [] }>()

const { t } = useI18n()

function hasPrev(): boolean {
  return props.result.page.offset > 0
}

function hasNext(): boolean {
  if (props.result.total !== undefined) {
    return props.result.page.offset + PAGE_SIZE < props.result.total
  }
  return props.result.rows.length === PAGE_SIZE
}

function copySql(): void {
  const sql = props.result.sql
  if (!sql) return
  navigator.clipboard?.writeText(sql).catch(() => legacyCopy(sql))
}

/** execCommand fallback for webviews without the async clipboard API. */
function legacyCopy(text: string): void {
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}
</script>

<template>
  <div
    class="flex h-7 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-[10px] text-muted-foreground"
  >
    <span
      v-if="result.sql"
      class="min-w-0 flex-1 cursor-pointer truncate font-mono text-muted-foreground"
      :title="result.sql"
      @click="copySql"
    >
      {{ result.sql }}
    </span>
    <div class="flex shrink-0 items-center gap-3">
      <span class="shrink-0">
        {{ t('workspace.rows', { count: result.rows.length }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </span>
      <div class="flex items-center gap-1">
        <UiButton variant="ghost" size="sm" :title="t('workspace.refresh')" @click="emit('refresh')">
          <RotateCw class="size-3" :class="loading ? 'animate-spin' : ''" />
        </UiButton>
        <UiButton variant="ghost" size="sm" :disabled="!hasPrev() || loading" @click="emit('prev')">‹</UiButton>
        <span>{{ result.page.offset + 1 }}–{{ result.page.offset + result.rows.length }}</span>
        <UiButton variant="ghost" size="sm" :disabled="!hasNext() || loading" @click="emit('next')">›</UiButton>
      </div>
    </div>
  </div>
</template>
