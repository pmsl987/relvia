<script setup lang="ts">
/**
 * Command palette (pattern layer): the spotlight-style prompt for
 * Everything-flavored access — type a fragment of the name, arrow to an
 * entry, Enter runs it. The query reads through the shared segmented
 * wildcard reader (lib/searchCore — space, % or * split the segments).
 * The component owns the form only (focus, filtering, keyboard
 * navigation, dismissal); entries and what they do stay with the host —
 * payload is opaque and echoed back on run.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { patternRegExp } from '@/lib/searchCore'

export interface PaletteItem {
  id: string
  title: string
  /** Right-aligned hint: a shortcut or a connection name. */
  label?: string
  group: string
  planned?: boolean
  /** Keep the palette open after running — entries that continue the
   *  session in place (a connection whose tables land while open). */
  keepOpen?: boolean
  payload: unknown
}

const props = defineProps<{
  open: boolean
  items: PaletteItem[]
}>()

const emit = defineEmits<{
  run: [item: PaletteItem]
  close: []
}>()

const { t } = useI18n()

const query = ref('')
const highlighted = ref(0)
const input = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)

// Typing filters a corpus that can hold tens of thousands of table
// entries, so the filter waits out a short pause (per keystroke a
// full scan is wasted when the user is mid-word). Clearing is
// immediate — Esc and the reopen reset must not lag. Enter flushes a
// pending filter first so the run reads what the user typed.
const FILTER_DEBOUNCE_MS = 120
let debounceTimer = 0
const debouncedQuery = ref('')

watch(query, (value) => {
  clearTimeout(debounceTimer)
  if (!value) {
    debouncedQuery.value = ''
    return
  }
  debounceTimer = window.setTimeout(() => (debouncedQuery.value = value), FILTER_DEBOUNCE_MS)
})

function flushFilter(): void {
  clearTimeout(debounceTimer)
  if (debouncedQuery.value === query.value) return
  // Enter reads the list on the next line, but the filtered watcher
  // only resyncs the cursor in a later microtask — resync here with the
  // same preserve-or-reset rule, or the run would index the new list
  // with a position chosen against the old one.
  const currentId = filtered.value[highlighted.value]?.id
  debouncedQuery.value = query.value
  if (currentId && filtered.value.some((item) => item.id === currentId)) return
  highlighted.value = 0
}

/** Render cap: the corpus is unbounded (an instance can carry tens of
 *  thousands of tables) and the list is a plain v-for — the cap is what
 *  keeps opening and typing off the DOM cliff. The corpus order is
 *  deterministic (commands first, tables per connection), so the cap
 *  cuts a stable prefix; the remainder count reads below the list. */
const MAX_RESULTS = 200
const matchResult = computed(() => {
  const pattern = patternRegExp(debouncedQuery.value)
  const matches = pattern ? props.items.filter((item) => pattern.test(item.title)) : props.items
  return {
    list: matches.length > MAX_RESULTS ? matches.slice(0, MAX_RESULTS) : matches,
    omitted: Math.max(0, matches.length - MAX_RESULTS),
  }
})

const filtered = computed(() => matchResult.value.list)

const omittedCount = computed(() => matchResult.value.omitted)

// A filter change puts the cursor back on the first entry — unless the
// entry under the cursor survived the change. Palette entries arrive
// progressively (per-connection catalog loads), and a landing must not
// yank the cursor back to the top while the user is already walking.
watch(filtered, (list, previous) => {
  const currentId = previous?.[highlighted.value]?.id
  if (currentId && list.some((item) => item.id === currentId)) return
  highlighted.value = 0
})

watch(
  () => props.open,
  async (open) => {
    if (!open) return
    query.value = ''
    debouncedQuery.value = ''
    highlighted.value = 0
    await nextTick()
    input.value?.focus()
  },
)

function move(delta: number): void {
  highlighted.value =
    (highlighted.value + delta + filtered.value.length) % filtered.value.length
  void nextTick(() =>
    list.value?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }),
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Enter') {
    flushFilter()
    const item = filtered.value[highlighted.value]
    if (!item) return
    event.preventDefault()
    emit('run', item)
    if (!item.keepOpen) emit('close')
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-40 bg-foreground/10"
      @mousedown.self="emit('close')"
    >
      <div
        class="absolute top-[15%] left-1/2 w-[30rem] max-w-[90vw] -translate-x-1/2 rounded-md border border-border bg-popover shadow-3"
      >
        <input
          ref="input"
          v-model="query"
          class="h-8 w-full bg-transparent px-3 text-2xs text-foreground outline-none placeholder:text-muted-foreground/60"
          :placeholder="t('palette.placeholder')"
          spellcheck="false"
          @keydown="onKeydown"
          @keydown.escape="emit('close')"
        />
        <div ref="list" class="max-h-80 overflow-auto border-t border-border p-1">
          <p v-if="filtered.length === 0" class="px-2 py-2 text-2xs text-muted-foreground">
            {{ t('palette.empty') }}
          </p>
          <template v-for="(item, index) in filtered" :key="item.id">
            <p
              v-if="index === 0 || filtered[index - 1].group !== item.group"
              class="px-2 pt-1.5 pb-0.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground"
            >
              {{ item.group }}
            </p>
            <button
              :data-active="index === highlighted ? '' : undefined"
              class="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-2xs"
              :class="[
                index === highlighted ? 'bg-accent text-foreground' : 'text-foreground',
                item.planned ? 'text-muted-foreground/60' : '',
              ]"
              @mouseenter="highlighted = index"
              @click="emit('run', item); !item.keepOpen && emit('close')"
            >
              <span class="min-w-0 flex-1 truncate font-mono">{{ item.title }}</span>
              <span v-if="item.label" class="shrink-0 text-3xs text-muted-foreground/70">
                {{ item.label }}
              </span>
              <span
                v-else-if="item.planned"
                class="shrink-0 text-3xs text-muted-foreground/60"
              >
                {{ t('editorMenu.planned') }}
              </span>
            </button>
          </template>
        </div>
        <p
          v-if="omittedCount > 0"
          class="border-t border-border px-2 py-1 text-3xs text-muted-foreground"
        >
          {{ t('palette.moreResults', { n: omittedCount.toLocaleString() }) }}
        </p>
      </div>
    </div>
  </Teleport>
</template>
