<script setup lang="ts">
/**
 * Search panel (pattern layer): the spotlight-style prompt for the
 * Search Everywhere convention — type a fragment of a name, arrow to
 * an entry, Enter runs it. The query reads through the shared
 * segmented wildcard reader (lib/searchCore — space, % or * split the
 * segments); matches rank by quality (searchFilter: title prefix,
 * title infix, keyword-only) and the render cap cuts the ranked list.
 * The component owns the form only (focus, debounce, filtering,
 * keyboard navigation, dismissal); entries and what they do stay with
 * the host sources — run carries the item back untouched, and the
 * panel reads only the display fields.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Command, PlugZap, Search, Table as TableIcon, X } from 'lucide-vue-next'
import UiInput from './UiInput.vue'
import UiOptionRow from './UiOptionRow.vue'
import { highlightRegExp, nameParts } from '@/lib/searchCore'
import { filterEntries } from './searchFilter'

export interface SearchItem {
  id: string
  title: string
  /** Extra searchable text, not displayed; a hit here ranks last. */
  keywords?: string
  /** Right-aligned hint: a shortcut, a host, or a connection name. */
  label?: string
  /** Render the right-aligned hint in monospace (shortcuts, host:port). */
  labelMono?: boolean
  /** Visual kind for the leading icon. */
  kind?: 'command' | 'connection' | 'table'
  group: string
  planned?: boolean
  /** Keep the panel open after running — entries that continue the
   *  session in place (a connection whose tables land while open). */
  keepOpen?: boolean
  /** Identifier rows (table names) render mono; UI text renders sans. */
  mono?: boolean
  /** The owning source's id; opaque to the panel — the dispatcher
   *  reads it on run. */
  sourceId: string
}

const props = defineProps<{
  open: boolean
  items: SearchItem[]
}>()

const emit = defineEmits<{
  run: [item: SearchItem]
  close: []
}>()

const { t } = useI18n()

const query = ref('')
const highlighted = ref(0)
const input = ref<InstanceType<typeof UiInput> | null>(null)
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
  const nextIndex = currentId ? filtered.value.findIndex((item) => item.id === currentId) : -1
  highlighted.value = nextIndex >= 0 ? nextIndex : 0
}

/** Render cap: the corpus is unbounded (an instance can carry tens of
 *  thousands of tables) and the list is a plain v-for — the cap is what
 *  keeps opening and typing off the DOM cliff. The cap cuts the ranked
 *  list, so its prefix is the best-ranked matches; the remainder count
 *  reads below the list. */
const MAX_RESULTS = 200
const filterResult = computed(() => filterEntries(props.items, debouncedQuery.value, MAX_RESULTS))
const filtered = computed(() => filterResult.value.list)
const omittedCount = computed(() => filterResult.value.omitted)

// The title's matched stretches, from the same query the filter ran.
// A hit that landed in the keywords only leaves the title whole — the
// pattern does not match the title alone.
const highlightPattern = computed(() => highlightRegExp(debouncedQuery.value))
const isSearching = computed(() => highlightPattern.value !== null)

// A filter change puts the cursor back on the first entry — unless the
// entry under the cursor survived the change. Panel entries arrive
// progressively (per-connection catalog loads), and a landing must not
// yank the cursor back to the top while the user is already walking.
watch(filtered, (current, previous) => {
  const currentId = previous?.[highlighted.value]?.id
  const nextIndex = currentId ? current.findIndex((item) => item.id === currentId) : -1
  highlighted.value = nextIndex >= 0 ? nextIndex : 0
})

// While an IME composition runs, keydown only reports interim state —
// Enter committing the composition must not run an entry and Escape
// must not close the panel. The flag clears on compositionend, blur,
// and open-state transitions (unmounting the input mid-composition
// can skip compositionend). isComposing covers keydowns before it.
let composing = false

function onCompositionStart(): void {
  composing = true
}

function onCompositionEnd(): void {
  composing = false
}

function onInputBlur(): void {
  composing = false
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (composing || event.isComposing) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    move(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    move(-1)
  } else if (event.key === 'Enter') {
    flushFilter()
    const item = filtered.value[highlighted.value]
    if (!item) return
    event.preventDefault()
    event.stopPropagation()
    emit('run', item)
    if (!item.keepOpen) emit('close')
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

watch(
  () => props.open,
  async (open) => {
    clearTimeout(debounceTimer)
    composing = false
    window.removeEventListener('keydown', onWindowKeydown, true)
    if (!open) return
    window.addEventListener('keydown', onWindowKeydown, true)
    query.value = ''
    debouncedQuery.value = ''
    highlighted.value = 0
    await nextTick()
    input.value?.inputEl?.focus()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearTimeout(debounceTimer)
  window.removeEventListener('keydown', onWindowKeydown, true)
})

function clearQuery(): void {
  query.value = ''
  input.value?.inputEl?.focus()
}

function move(delta: number): void {
  if (filtered.value.length === 0) return
  highlighted.value =
    (highlighted.value + delta + filtered.value.length) % filtered.value.length
  void nextTick(() =>
    list.value?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }),
  )
}

// Hover takes the highlight only on a real pointer displacement: when
// rows scroll under a stationary cursor, Chromium fires hover events
// with the same coordinates, and letting them through steals the
// keyboard walk back to the hovered row (the down-arrow bounce).
let lastHoverX = -1
let lastHoverY = -1
function hoverRow(index: number, event: MouseEvent): void {
  if (event.clientX === lastHoverX && event.clientY === lastHoverY) return
  lastHoverX = event.clientX
  lastHoverY = event.clientY
  highlighted.value = index
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-40 bg-black/15"
      @mousedown.self="emit('close')"
    >
      <div
        class="absolute top-[15%] left-1/2 w-[40rem] max-w-[90vw] -translate-x-1/2 overflow-hidden rounded-md border border-border bg-popover/90 shadow-3 backdrop-blur-md"
      >
        <div class="flex h-9 items-center gap-2 border-b border-border px-3">
          <Search class="size-3.5 shrink-0 text-muted-foreground/70" />
          <UiInput
            ref="input"
            v-model="query"
            bare
            class="h-full min-w-0 flex-1 placeholder:text-muted-foreground/60"
            :placeholder="t('search.placeholder')"
            spellcheck="false"
            @compositionstart="onCompositionStart"
            @compositionend="onCompositionEnd"
            @blur="onInputBlur"
          />
          <button
            v-if="query"
            type="button"
            class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            :aria-label="t('search.clear')"
            @mousedown.left.prevent="clearQuery"
          >
            <X class="size-3" />
          </button>
        </div>
        <div ref="list" class="max-h-96 overflow-auto p-1 text-2xs">
          <p v-if="filtered.length === 0" class="px-2 py-4 text-center text-2xs text-muted-foreground">
            {{ t('search.empty') }}
          </p>
          <template v-for="(item, index) in filtered" :key="item.id">
            <div
              v-if="!isSearching && (index === 0 || filtered[index - 1].group !== item.group)"
              class="px-2 py-1 text-3xs text-muted-foreground"
              :class="index > 0 ? 'mt-1 border-t border-border/60 pt-1.5' : ''"
            >
              {{ item.group }}
            </div>
            <!-- The press keeps the prompt focused (mousedown.left.prevent) —
                 running from the keyboard never blurs the typing
                 surface; hover walks the cursor's row. -->
            <UiOptionRow
              :data-active="index === highlighted ? '' : undefined"
              :active="index === highlighted"
              :muted="item.planned"
              @mousemove="hoverRow(index, $event)"
              @mousedown.left.prevent="emit('run', item); !item.keepOpen && emit('close')"
            >
              <TableIcon
                v-if="item.kind === 'table'"
                class="size-3 shrink-0 text-muted-foreground"
              />
              <PlugZap
                v-else-if="item.kind === 'connection'"
                class="size-3 shrink-0 text-muted-foreground"
              />
              <Command
                v-else
                class="size-3 shrink-0 text-muted-foreground/70"
              />
              <span
                class="min-w-0 flex-1 truncate"
                :class="item.mono ? 'font-mono' : ''"
                :title="item.title"
              >
                <span
                  v-for="(part, pi) in nameParts(item.title, highlightPattern)"
                  :key="pi"
                  :class="part.hit ? 'search-hit rounded' : ''"
                >{{ part.text }}</span>
              </span>
              <span
                v-if="item.label"
                class="ml-auto max-w-[28%] shrink-0 truncate text-3xs text-muted-foreground"
                :class="item.labelMono ? 'font-mono' : ''"
                :title="item.label"
              >
                {{ item.label }}
              </span>
              <span
                v-else-if="item.planned"
                class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
              >
                {{ t('editorMenu.planned') }}
              </span>
              <span
                v-else-if="isSearching"
                class="ml-auto max-w-[28%] shrink-0 truncate text-3xs text-muted-foreground/70"
                :title="item.group"
              >
                {{ item.group }}
              </span>
            </UiOptionRow>
          </template>
        </div>
        <p
          v-if="omittedCount > 0"
          class="border-t border-border px-3 py-1.5 text-3xs text-muted-foreground"
        >
          {{ t('search.moreResults', { n: omittedCount.toLocaleString() }) }}
        </p>
      </div>
    </div>
  </Teleport>
</template>
