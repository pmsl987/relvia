<script setup lang="ts">
/**
 * Status footer of a table tab: executed-SQL readout (click to copy)
 * and the loading progress — rows accumulate as the user scrolls, so
 * the readout is loaded-of-total, not page numbers. Staged edits add
 * a modified-rows count to the stats and surface the last apply
 * failure; the commit buttons themselves live in the toolbar.
 */
import { useI18n } from 'vue-i18n'
import { Loader2 } from 'lucide-vue-next'
import type { QueryResult } from '@/api/query'

defineProps<{
  result: QueryResult
  /** The next page is arriving (scrolling continues meanwhile). */
  appending: boolean
  /** Rows with staged edits; 0 when clean. */
  pendingRows?: number
  /** Rows staged for deletion; shown beside the modified count. */
  pendingDeletes?: number
  /** Last apply failure (shown inline until the next attempt). */
  applyError?: string
  /** The last apply was stopped by the user; the buffer survives. */
  applyCancelled?: boolean
  /** A replacing load dropped this many staged rows. */
  droppedRows?: number
}>()

const { t } = useI18n()
</script>

<template>
  <div
    class="flex h-7 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-2xs text-muted-foreground"
  >
    <span v-if="applyError" class="min-w-0 flex-1 truncate text-error-text" :title="applyError">
      {{ applyError }}
    </span>
    <span v-else-if="droppedRows" class="min-w-0 flex-1 truncate">
      {{ t('edit.droppedByReload', { rows: droppedRows.toLocaleString() }) }}
    </span>
    <span v-else-if="applyCancelled" class="min-w-0 flex-1 truncate">
      {{ t('edit.applyCancelled') }}
    </span>
    <span
      v-else-if="result.sql"
      class="min-w-0 flex-1 cursor-text truncate font-mono text-muted-foreground select-text"
      :title="result.sql"
    >
      {{ result.sql }}
    </span>
    <div class="flex shrink-0 items-center gap-3">
      <span v-if="pendingRows || pendingDeletes" class="shrink-0 font-medium text-foreground">
        <template v-if="pendingRows">
          {{ t('edit.modified', { rows: pendingRows.toLocaleString() }) }}
        </template>
        <template v-if="pendingRows && pendingDeletes"> · </template>
        <template v-if="pendingDeletes">
          {{ t('edit.deleted', { rows: pendingDeletes.toLocaleString() }) }}
        </template>
      </span>
      <span class="shrink-0">
        {{ t('workspace.loaded', { count: result.rows.length.toLocaleString() }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </span>
      <span v-if="appending" class="flex shrink-0 items-center gap-1">
        <Loader2 class="size-3 animate-spin" />
        {{ t('workspace.loadingMore') }}
      </span>
    </div>
  </div>
</template>
