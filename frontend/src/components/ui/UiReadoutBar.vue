<script setup lang="ts">
/**
 * Readout bar: one h-7 line of persistent readouts — executed SQL,
 * the last apply failure, dropped-row counts.
 * Callers hand entries; the bar owns the form: hairline top border,
 * mono line with tooltip. The line is a read-only input: an
 * overflowing tail is reached the input way — click in, then the
 * cursor keys or End carry the view; selection and dragging stay
 * native. Read-only by contract — controls never live here.
 */
import { computed } from 'vue'
import type { ReadoutEntry } from '@/lib/readout'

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
    <input
      v-if="shown"
      class="h-full min-w-0 flex-1 bg-transparent font-mono text-2xs outline-none"
      :class="shown.tone === 'error' ? 'text-error-text' : 'text-muted-foreground'"
      :value="shown.text"
      :title="shown.title ?? shown.text"
      readonly
      spellcheck="false"
    />
  </div>
</template>
