<script setup lang="ts">
/**
 * Readout footer of a table tab: the executed-SQL text (click to
 * copy) and the contextual lines — the last apply failure, the rows a
 * replacing load dropped, the stopped apply. The stats and the pager
 * live on the verb bar's right; this line stays a pure readout.
 */
import { useI18n } from 'vue-i18n'
import type { QueryResult } from '@/api/query'

defineProps<{
  result: QueryResult
  /** Last apply failure (shown inline until the next attempt). */
  applyError?: string
  /** The last apply was stopped by the user; the buffer survives. */
  applyCancelled?: boolean
  /** A replacing load dropped this many staged rows. */
  droppedRows?: number
  /** Column metadata failed to load: no primary key, the grid is
   *  read-only for this tab's life. */
  metadataReadonly?: boolean
}>()

const { t } = useI18n()
</script>

<template>
  <div
    class="flex h-7 shrink-0 items-center border-t border-border px-3 font-mono text-2xs text-muted-foreground"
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
    <span v-else-if="metadataReadonly" class="min-w-0 flex-1 truncate">
      {{ t('edit.metadataReadonly') }}
    </span>
    <span
      v-else-if="result.sql"
      class="min-w-0 flex-1 cursor-text truncate font-mono text-muted-foreground select-text"
      :title="result.sql"
    >
      {{ result.sql }}
    </span>
  </div>
</template>
