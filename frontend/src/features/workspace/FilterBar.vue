<script setup lang="ts">
/**
 * Free-WHERE filter bar. The tab (TableTab) owns the text; the parser
 * feeds two non-blocking hints — token colors behind the input and the
 * unknown-column squiggle (unparseable text is simply unchecked).
 */
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { KeyRound, Link2, Play, X } from 'lucide-vue-next'
import {
  highlightSpans,
  insideStringLiteral,
  validateWhere,
  type HighlightSpan,
  type ParseFailure,
} from './whereParser'
import type { ColumnMeta } from '@/features/schema-tree/schemaTree'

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
watch(
  () => props.text,
  (text) => {
    draft.value = text
    dismissCompletion() // injected text resets the suggestion session
  },
)

const columnSet = computed(() => new Set(props.columns.map((column) => column.name)))
const relationSet = computed(() => new Set(props.relationColumns))

// --- syntax highlight: transparent input text over a colored backdrop
// (same font/padding → mono glyphs align exactly) ---
const composing = ref(false)
const backdropEl = ref<HTMLElement | null>(null)
const highlightSegments = computed(() => highlightSpans(draft.value))
const parseError = computed<ParseFailure | null>(() => validateWhere(draft.value))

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

const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

/** Completion session state — one concept, one shape (the popup's word
 *  fragment, keyboard highlight, and stage flags change together). */
const completion = reactive({
  /** Identifier fragment under the caret ('' while inside strings). */
  word: '',
  /** Highlighted popup item; -1 = none (fresh focus means Enter=RUN). */
  highlighted: 0,
  /** Focus-on-empty opened the full column list. */
  forceOpen: false,
  /** Caret right after a known column → operator suggestions. */
  afterColumn: false,
  /** Caret in a value position (after = / , / LIKE / IN / BETWEEN). */
  inValue: false,
})

// Query the item by data-index after patch, NOT via a per-item :ref —
// when the highlight moves, the old item's ref unbind fires fn(null)
// AFTER the new item's bind when moving up, nulling the value and
// silently killing the scroll.
watch(
  () => completion.highlighted,
  () => {
    listEl.value
      ?.querySelector<HTMLElement>(`[data-index="${completion.highlighted}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  },
  { flush: 'post' },
)

const OPERATORS = [
  { insert: '=', label: 'filter.opEq' },
  { insert: '!=', label: 'filter.opNe' },
  { insert: '>', label: 'filter.opGt' },
  { insert: '>=', label: 'filter.opGe' },
  { insert: '<', label: 'filter.opLt' },
  { insert: '<=', label: 'filter.opLe' },
  { insert: 'LIKE', label: 'filter.opLike' },
  { insert: 'IN', label: 'filter.opIn' },
  { insert: 'BETWEEN', label: 'filter.opBetween' },
  { insert: 'IS NULL', label: 'filter.opIsNull' },
] as const

const OPERATOR_KEYWORDS = new Set(['AND', 'OR', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'IS', 'NULL', 'SELECT', 'ON'])

/** Operator stage: caret right after a KNOWN column with no operator
 *  between that column and the caret (a bare word after an operator is
 *  a value being typed — no suggestions there). */
function detectOperatorStage(before: string): boolean {
  const identifier = /([A-Za-z_][A-Za-z0-9_]*|`[^`]+`)\s*$/.exec(before)
  if (!identifier) return false
  const name = identifier[1].replace(/^`|`$/g, '')
  if (OPERATOR_KEYWORDS.has(name.toUpperCase())) return false
  if (!columnSet.value.has(name)) return false
  const preceding = before.slice(0, identifier.index).trimEnd()
  const lastToken = preceding.split(/\s+/).pop() ?? ''
  return !/[=<>!,(]$/.test(lastToken)
}

/** Operators, filtered by the fragment when one is being typed
 *  (…date BETW… narrows to BETWEEN). */
const operatorMatches = computed(() => {
  if (!completion.afterColumn) return []
  const fragment = completion.word.toUpperCase()
  if (fragment === '') return OPERATORS
  return OPERATORS.filter((operator) => operator.insert.startsWith(fragment))
})

const columnMatches = computed<ColumnMeta[]>(() => {
  const word = completion.word.toLowerCase()
  if (completion.forceOpen) return props.columns
  if (word === '') return []
  return props.columns.filter((column) => column.name.toLowerCase().includes(word))
})

/** Identifier fragment under the caret; off inside string literals. */
function syncCompletion(event: Event): void {
  const el = event.target as HTMLInputElement
  const caret = el.selectionStart ?? 0
  const before = el.value.slice(0, caret)
  const inString = insideStringLiteral(before)
  const word = inString ? '' : /[`]?[A-Za-z_][A-Za-z0-9_]*$/.exec(before)?.[0] ?? ''
  completion.word = word
  if (word !== '') completion.forceOpen = false
  const prefix = before.slice(0, caret - word.length).trimEnd()
  // A fragment right after an operator/comma/LIKE/IN/BETWEEN is a VALUE
  // being typed — suggesting columns there is noise, not help.
  completion.inValue =
    word !== '' && (/[=<>!,]$/.test(prefix) || /\b(LIKE|IN|BETWEEN)$/i.test(prefix))
  // Operator stage: caret right after a known column, OR typing an
  // operator keyword that follows one (…date BETW…).
  completion.afterColumn =
    !inString && !completion.inValue && detectOperatorStage(word === '' ? before : prefix)
}

// A new fragment restarts the selection; moving within it does not.
watch(
  () => completion.word,
  () => {
    completion.highlighted = 0
  },
)

/** First focus on an empty input opens the full column list — with
 *  nothing preselected: Enter means RUN here, not "take a column". */
function onFocusOpen(event: FocusEvent): void {
  const el = event.target as HTMLInputElement
  if (el.value === '') {
    completion.forceOpen = true
    completion.word = ''
    completion.highlighted = -1
  } else {
    syncCompletion(event)
  }
}

function complete(name: string, isOperator = false): void {
  const el = inputEl.value
  if (!el || (completion.word === '' && !completion.forceOpen && !isOperator)) return
  const caret = el.selectionStart ?? 0
  // Replace the typed fragment — an operator picked with a fragment
  // active (BETW → BETWEEN) must not append after it.
  const start = caret - completion.word.length
  const inserted = isOperator ? name + ' ' : name
  dismissCompletion()
  draft.value = draft.value.slice(0, start) + inserted + draft.value.slice(caret)
  void nextTick(() => {
    el.focus()
    const after = start + inserted.length
    el.setSelectionRange(after, after)
  })
}

/** Close the suggestion popup — leaving or committing the input ends
 *  the session (Esc, blur, run, complete, text injection). */
function dismissCompletion(): void {
  completion.word = ''
  completion.forceOpen = false
  completion.afterColumn = false
}

function run(): void {
  dismissCompletion() // committing the text ends the suggestion session
  emit('run', draft.value.trim())
}

/** Clear resets the filter and reruns — the tab reloads unfiltered. */
function clear(): void {
  draft.value = ''
  run()
}

/** Suggestions are up (and their keys are theirs to take). */
const completionActive = computed(
  () =>
    !completion.inValue &&
    (completion.afterColumn ? operatorMatches.value.length : columnMatches.value.length) > 0,
)

function onKeydown(event: KeyboardEvent): void {
  if (completionActive.value) {
    const matchCount = completion.afterColumn
      ? operatorMatches.value.length
      : columnMatches.value.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (completion.highlighted < 0) {
        completion.highlighted = event.key === 'ArrowDown' ? 0 : matchCount - 1
      } else {
        completion.highlighted =
          (completion.highlighted + (event.key === 'ArrowDown' ? 1 : -1) + matchCount) % matchCount
      }
      return
    }
    // With nothing highlighted (fresh focus popup), Enter falls through
    // to run and Tab keeps its native focus move.
    if (completion.highlighted >= 0 && (event.key === 'Tab' || event.key === 'Enter')) {
      event.preventDefault()
      const picked = completion.afterColumn
        ? operatorMatches.value[completion.highlighted]!.insert
        : columnMatches.value[completion.highlighted]!.name
      // Accept only when it would change the text — a fully typed name
      // means Enter wants to RUN, not "complete" into itself.
      if (picked !== completion.word) {
        if (completion.afterColumn) complete(picked, true)
        else complete(picked)
      } else {
        run()
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      dismissCompletion()
      return
    }
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    run()
  }
}
</script>

<template>
  <div class="flex min-h-8 items-center gap-2 px-2 py-1">
    <div class="min-w-0 flex-1">
      <div class="relative">
        <div class="relative flex min-h-7 items-center rounded-sm border border-border bg-card px-1.5 py-0.5 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary/25">
          <input
            ref="inputEl"
            v-model="draft"
            class="h-6 min-w-0 flex-1 bg-transparent pr-5 font-mono text-xs caret-foreground outline-none selection:bg-primary/30 placeholder:text-muted-foreground"
            :class="composing ? 'text-foreground' : 'text-transparent'"
            :placeholder="t('filter.wherePlaceholder')"
            spellcheck="false"
            @keydown="onKeydown"
            @input="syncCompletion"
            @click="syncCompletion"
            @focus="onFocusOpen"
            @blur="dismissCompletion"
            @scroll="syncBackdropScroll"
            @compositionstart="composing = true"
            @compositionend="composing = false"
          />
          <!-- colored backdrop: mirrors the input's font and padding so
               the mono glyphs align; hidden during IME composition.
               right = container padding + the input's pr-5 clear-button
               reserve — keeps the mirror's clip edge on the text itself. -->
          <div
            v-if="!composing && draft !== ''"
            ref="backdropEl"
            aria-hidden="true"
            class="pointer-events-none absolute inset-y-0 left-1.5 right-[26px] flex items-center overflow-hidden font-mono text-xs whitespace-pre"
          >
            <span v-for="(span, index) in highlightSegments" :key="index" :class="spanClass(span)">{{ span.text }}</span>
          </div>

          <!-- clear: reset the filter and rerun unfiltered -->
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
          v-if="completionActive"
          class="absolute left-0 top-full z-40 mt-1 w-72 rounded-md border border-border bg-popover py-1 text-xs shadow-2"
        >
          <div class="border-b border-border px-2 py-1 text-[10px] text-muted-foreground">
            {{ t(completion.afterColumn ? 'filter.operatorHeader' : 'filter.fieldHeader') }}
          </div>
          <div ref="listEl" class="max-h-56 overflow-auto">
            <!-- operator items (after a known column) -->
            <template v-if="completion.afterColumn">
              <button
                v-for="(operator, index) in operatorMatches"
                :key="operator.insert"
                :data-index="index"
                class="flex w-full cursor-pointer items-center gap-2 px-2 py-1 text-left font-mono hover:bg-accent"
                :class="index === completion.highlighted ? 'bg-accent' : ''"
                @mousedown.prevent="complete(operator.insert, true)"
                @mousemove="completion.highlighted = index"
              >
                <span class="font-semibold">{{ operator.insert }}</span>
                <span class="ml-auto text-[10px] text-muted-foreground">{{ t(operator.label) }}</span>
              </button>
            </template>
            <!-- column items -->
            <template v-else>
              <button
                v-for="(column, index) in columnMatches"
                :key="column.name"
                :data-index="index"
                class="flex w-full cursor-pointer items-center gap-2 px-2 py-1 text-left hover:bg-accent"
                :class="index === completion.highlighted ? 'bg-accent' : ''"
                @mousedown.prevent="complete(column.name)"
                @mousemove="completion.highlighted = index"
              >
                <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning" />
                <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
                <span :class="column.is_primary ? 'font-semibold' : ''">{{ column.name }}</span>
                <span class="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">{{ column.type }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- run: explicit execution, same as Enter -->
    <button
      class="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-transparent px-2 text-xs text-primary hover:border-primary/40 hover:bg-primary/5"
      :title="t('filter.run')"
      @mousedown.prevent
      @click="run"
    >
      <Play class="size-3" />
      <span>{{ t('filter.run') }}</span>
    </button>
  </div>
</template>
