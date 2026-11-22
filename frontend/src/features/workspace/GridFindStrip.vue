<script setup lang="ts">
/**
 * The locate strip (Ctrl+F over the data grid): a transient float, not
 * a filter bar — the grid keeps every row; matches scroll into view
 * and breathe. Dumb UI: the host owns the query, the matches, and the
 * position; this strip only types, counts, and steps.
 */
import { nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronUp, X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  query: string
  /** The active match's 0-based index and the match count (0 when the
   *  query is empty or matches nothing). */
  position: number
  count: number
}>()

const emit = defineEmits<{
  query: [text: string]
  step: [delta: 1 | -1]
  close: []
}>()

const { t } = useI18n()
const inputEl = ref<HTMLInputElement | null>(null)

// Opening the strip takes the keyboard with it — find-then-type is the
// whole gesture. Reopening re-selects so retyping replaces the query.
watch(
  () => props.open,
  (open) => {
    if (open) {
      void nextTick(() => {
        inputEl.value?.focus()
        inputEl.value?.select()
      })
    }
  },
)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  if (event.key === 'Enter' || event.key === 'F3') {
    event.preventDefault()
    emit('step', event.shiftKey ? -1 : 1)
  }
}
</script>

<template>
  <div
    v-if="open"
    class="absolute right-2 top-1 z-30 flex items-center gap-1 rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
  >
    <input
      ref="inputEl"
      :value="query"
      class="h-6 w-44 rounded bg-transparent px-1.5 font-mono text-xs caret-foreground text-foreground outline-none selection:bg-foreground/20 placeholder:text-muted-foreground/60"
      :placeholder="t('workspace.findPlaceholder')"
      spellcheck="false"
      @input="emit('query', ($event.target as HTMLInputElement).value)"
      @keydown="onKeydown"
    />
    <span class="min-w-11 text-center font-mono text-3xs text-muted-foreground">
      {{ count === 0 ? t('workspace.findNone') : `${position + 1}/${count}` }}
    </span>
    <button
      type="button"
      class="rounded p-0.5 cursor-pointer text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.findPrev')"
      @click="emit('step', -1)"
    >
      <ChevronUp class="size-3" />
    </button>
    <button
      type="button"
      class="rounded p-0.5 cursor-pointer text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.findNext')"
      @click="emit('step', 1)"
    >
      <ChevronDown class="size-3" />
    </button>
    <button
      type="button"
      class="rounded p-0.5 cursor-pointer text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
      :title="t('workspace.close')"
      @click="emit('close')"
    >
      <X class="size-3" />
    </button>
  </div>
</template>
