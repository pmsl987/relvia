<script setup lang="ts">
/**
 * Free-WHERE filter bar: transparent input text over a colored backdrop
 * (token colors + the unknown-column squiggle), the completion popup
 * (useWhereCompletion), and run/clear. The tab (TableTab) owns the
 * text; this bar is controlled.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { KeyRound, Link2, Play, X } from 'lucide-vue-next'
import {
  highlightSpans,
  validateWhere,
  type HighlightSpan,
  type ParseFailure,
} from './whereParser'
import type { ColumnMeta } from '@/features/schema-tree/schemaTree'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { useWhereCompletion } from './useWhereCompletion'

const props = defineProps<{
  /** The tab-owned WHERE text — this bar is controlled. */
  text: string
  /** Column metadata of this table (completion + existence check). */
  columns: ColumnMeta[]
  /** Relation-endpoint column names of THIS table (link icon). */
  relationColumns: string[]
}>()
const emit = defineEmits<{
  /** Commit the (possibly edited) text and run — Enter, clear. */
  run: [text: string]
}>()

const { t } = useI18n()

const draft = ref(props.text)
const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

function run(): void {
  reset() // committing the text ends the suggestion session
  emit('run', draft.value.trim())
}

const {
  completion: session,
  active,
  operatorMatches,
  columnMatches,
  sync: onCaret,
  onFocus,
  reset,
  pick,
  onKeydown,
} = useWhereCompletion({
  draft,
  inputEl,
  listEl,
  columns: computed(() => props.columns),
  onRun: run,
})

watch(
  () => props.text,
  (text) => {
    draft.value = text
    reset() // injected text resets the suggestion session
  },
)

/** Clear resets the filter and reruns — the tab reloads unfiltered. */
function clear(): void {
  draft.value = ''
  run()
}

const relationSet = computed(() => new Set(props.relationColumns))

// --- syntax highlight: transparent input text over a colored backdrop
// (same font/padding → mono glyphs align exactly) ---
const composing = ref(false)
const backdropEl = ref<HTMLElement | null>(null)
const highlightSegments = computed(() => highlightSpans(draft.value))
const parseError = computed<ParseFailure | null>(() => validateWhere(draft.value))
const columnSet = computed(() => new Set(props.columns.map((column) => column.name)))

/** Token → color: language words colored, identifiers stay neutral
 *  (they are data, not syntax); unknown ones get the spell-check
 *  squiggle — but only on text we fully parsed (idents inside a
 *  subquery are not ours to judge). */
function spanClass(span: HighlightSpan): string {
  if (span.kind === 'keyword') return 'text-primary'
  if (span.kind === 'string') return 'text-success'
  if (span.kind === 'number') return 'text-warning'
  if (span.kind === 'op') return 'text-muted-foreground'
  if (span.kind === 'ident' && !parseError.value) {
    const name = span.text.replace(/^`|`$/g, '')
    if (!columnSet.value.has(name)) {
      return 'underline decoration-error decoration-wavy underline-offset-2'
    }
  }
  return ''
}

/** The input scrolls internally when the text overflows; the backdrop
 *  layer follows. */
function syncBackdropScroll(event: Event): void {
  const el = event.target as HTMLInputElement
  if (backdropEl.value) {
    backdropEl.value.style.transform = `translateX(${-el.scrollLeft}px)`
  }
}

// --- context menu: the app's own edit menu, not the WebView default ---
const editMenu = ref<{ x: number; y: number } | null>(null)

function onInputContext(event: MouseEvent): void {
  editMenu.value = { x: event.clientX, y: event.clientY }
}
</script>

<template>
  <div class="flex min-h-7 items-center gap-2 px-2 py-1">
    <div class="min-w-0 flex-1">
      <div class="relative">
        <div class="relative flex min-h-7 items-center rounded border border-border bg-background px-1.5 py-0.5 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/25">
          <input
            ref="inputEl"
            v-model="draft"
            class="h-6 min-w-0 flex-1 bg-transparent pr-12 font-mono text-xs caret-foreground outline-none selection:bg-primary/30 placeholder:text-muted-foreground"
            :class="composing ? 'text-foreground' : 'text-transparent'"
            :placeholder="t('filter.wherePlaceholder')"
            spellcheck="false"
            @keydown="onKeydown"
            @input="onCaret"
            @click="onCaret"
            @focus="onFocus"
            @blur="reset"
            @scroll="syncBackdropScroll"
            @compositionstart="composing = true"
            @compositionend="composing = false"
            @contextmenu.prevent.stop="onInputContext"
          />
          <!-- colored backdrop: mirrors the input's font and padding so
               the mono glyphs align; hidden during IME composition.
               right = the run/clear reserve — keeps the mirror's clip
               edge on the text itself. -->
          <div
            v-if="!composing && draft !== ''"
            ref="backdropEl"
            aria-hidden="true"
            class="pointer-events-none absolute inset-y-0 left-1.5 right-[52px] flex items-center overflow-hidden font-mono text-xs whitespace-pre"
          >
            <span v-for="(span, index) in highlightSegments" :key="index" :class="spanClass(span)">{{ span.text }}</span>
          </div>

          <!-- run + clear live inside the field edge: next to the caret
               at the end of the text, not a trip to the far right -->
          <button
            class="absolute inset-y-0 right-6 z-10 flex cursor-pointer items-center text-primary hover:text-foreground"
            :title="t('filter.run')"
            @mousedown.prevent
            @click="run"
          >
            <Play class="size-3" />
          </button>
          <button
            v-if="draft !== ''"
            class="absolute inset-y-0 right-0.5 z-10 flex cursor-pointer items-center text-muted-foreground hover:text-foreground"
            :title="t('filter.clear')"
            @mousedown.prevent
            @click="clear"
          >
            <X class="size-3" />
          </button>
        </div>

        <div
          v-if="active"
          class="absolute left-0 top-full z-40 mt-1 w-72 rounded-md border border-border bg-popover/90 p-1 text-2xs shadow-3 backdrop-blur-md"
        >
          <div class="border-b border-border px-2 py-1 text-3xs text-muted-foreground">
            {{ t(session.afterColumn ? 'filter.operatorHeader' : 'filter.fieldHeader') }}
          </div>
          <div ref="listEl" class="max-h-56 overflow-auto">
            <!-- operator items (after a known column) -->
            <template v-if="session.afterColumn">
              <button
                v-for="(operator, index) in operatorMatches"
                :key="operator.insert"
                :data-index="index"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
                :class="index === session.highlighted ? 'bg-accent' : ''"
                @mousedown.prevent="pick(operator.insert, true)"
                @mousemove="session.highlighted = index"
              >
                <span class="font-mono font-semibold">{{ operator.insert }}</span>
                <span class="ml-auto text-3xs text-muted-foreground">{{ t(operator.label) }}</span>
              </button>
            </template>
            <!-- column items -->
            <template v-else>
              <button
                v-for="(column, index) in columnMatches"
                :key="column.name"
                :data-index="index"
                class="flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-foreground/5"
                :class="index === session.highlighted ? 'bg-accent' : ''"
                @mousedown.prevent="pick(column.name)"
                @mousemove="session.highlighted = index"
              >
                <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning" />
                <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
                <span class="font-mono" :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
                <span class="ml-auto shrink-0 font-mono text-3xs text-muted-foreground">{{ column.type }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>

    <UiEditMenu
      :input="inputEl"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="editMenu = null"
    />
  </div>
</template>
