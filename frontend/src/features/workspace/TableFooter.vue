<script setup lang="ts">
/**
 * Status footer of a table tab: executed-SQL readout (click to copy),
 * the page stats, and the pager. Pages are position windows — the
 * verbs are first / previous / next / last. Read-only by design: the
 * staged counts and their verbs live on the data verb bar above;
 * this line mirrors results.
 */
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Loader2 } from 'lucide-vue-next'
import type { QueryResult } from '@/api/query'

defineProps<{
  result: QueryResult
  page: number
  /** Pages known from the total; 0 while the count has not landed —
   *  forward stays open, the last-page verb waits. */
  totalPages: number
  /** Forward is possible (a full page without a total yet, or a known
   *  page beyond this one). */
  canNext: boolean
  loading?: boolean
  /** Last apply failure (shown inline until the next attempt). */
  applyError?: string
  /** The last apply was stopped by the user; the buffer survives. */
  applyCancelled?: boolean
  /** A replacing load dropped this many staged rows. */
  droppedRows?: number
}>()

const emit = defineEmits<{ page: [target: number] }>()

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
      <span class="shrink-0">
        {{ t('workspace.loaded', { count: result.rows.length.toLocaleString() }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </span>
      <Loader2 v-if="loading" class="size-3 shrink-0 animate-spin" />
      <nav class="flex shrink-0 items-center gap-1">
        <button
          type="button"
          class="rounded p-0.5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="loading || page <= 1"
          :title="t('workspace.firstPage')"
          @click="emit('page', 1)"
        >
          <ChevronsLeft class="size-3" />
        </button>
        <button
          type="button"
          class="rounded p-0.5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="loading || page <= 1"
          :title="t('workspace.prevPage')"
          @click="emit('page', page - 1)"
        >
          <ChevronLeft class="size-3" />
        </button>
        <span class="min-w-14 text-center tabular-nums">
          {{
            totalPages > 0
              ? t('workspace.pageOf', { page, totalPages })
              : t('workspace.pageSingle', { page })
          }}
        </span>
        <button
          type="button"
          class="rounded p-0.5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="loading || !canNext"
          :title="t('workspace.nextPage')"
          @click="emit('page', page + 1)"
        >
          <ChevronRight class="size-3" />
        </button>
        <button
          type="button"
          class="rounded p-0.5 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
          :disabled="loading || totalPages === 0 || page >= totalPages"
          :title="t('workspace.lastPage')"
          @click="emit('page', totalPages)"
        >
          <ChevronsRight class="size-3" />
        </button>
      </nav>
    </div>
  </div>
</template>
