<script setup lang="ts">
/**
 * Readout bar: one h-7 line of persistent readouts — executed SQL,
 * the last apply failure, dropped-row counts.
 * Callers hand entries; the bar owns the form: hairline top border,
 * mono truncation with tooltip, selectable text. Read-only by
 * contract — controls never live here.
 */
import { computed } from 'vue'
import type { ReadoutEntry } from './readoutBar'

const props = defineProps<{
  entries: ReadoutEntry[]
  /** Resident surface: renders the empty line when no entry has text,
   *  so the bar never appears or disappears with events. */
  resident?: boolean
}>()

const shown = computed(() => props.entries.find((entry) => entry.text !== ''))
</script>

<template>
  <div
    v-if="shown || resident"
    class="flex h-7 shrink-0 items-center border-t border-border px-3 font-mono text-2xs text-muted-foreground"
  >
    <span
      v-if="shown"
      class="min-w-0 flex-1 cursor-text truncate select-text"
      :class="shown.tone === 'error' ? 'text-error-text' : ''"
      :title="shown.title ?? shown.text"
    >{{ shown.text }}</span>
  </div>
</template>
