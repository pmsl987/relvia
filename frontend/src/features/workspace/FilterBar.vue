<script setup lang="ts">
/**
 * Free-WHERE filter bar: transparent input text over a colored backdrop
 * (token colors + the unknown-column squiggle), the completion popup
 * (useWhereCompletion), and run. The tab (TablePage) owns the text;
 * this bar is controlled.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { KeyRound, Link2 } from 'lucide-vue-next'
import {
  highlightSpans,
  validateWhere,
  type HighlightSpan,
  type ParseFailure,
} from './whereParser'
import type { ColumnMeta } from '@/api/metadata'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import UiOptionRow from '@/components/ui/UiOptionRow.vue'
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
  /** Commit the (possibly edited) text and run — Enter. */
  run: [text: string]
}>()

const { t } = useI18n()

const draft = ref(props.text)
const inputEl = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)

// Hover takes the highlight only on a real pointer displacement: when
// rows scroll under a stationary cursor, Chromium fires a synthetic
// mousemove with the same coordinates, and letting it through steals
// the keyboard walk back to the hovered row (the down-arrow bounce).
let lastHoverX = -1
let lastHoverY = -1
function hoverRow(index: number, event: MouseEvent): void {
  if (event.clientX === lastHoverX && event.clientY === lastHoverY) return
  lastHoverX = event.clientX
  lastHoverY = event.clientY
  session.highlighted = index
}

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

// The run button lives in the action row below the field; it drives
// the draft through this handle instead of leaking it out.
defineExpose({ run })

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
  if (span.kind === 'keyword') return 'text-[var(--syntax-keyword)]'
  if (span.kind === 'string') return 'text-success-text'
  if (span.kind === 'number') return 'text-warning-text'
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
        <div class="relative flex min-h-7 min-w-0 flex-1 items-center rounded border border-border bg-card px-1.5 py-0.5 focus-within:border-ring">
          <input
            ref="inputEl"
            v-model="draft"
            class="h-6 min-w-0 flex-1 bg-transparent font-mono text-xs caret-foreground outline-none selection:bg-primary/30"
            :class="composing ? 'text-foreground' : 'text-transparent'"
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
               the mono glyphs align; hidden during IME composition. -->
          <div
            v-if="!composing && draft !== ''"
            ref="backdropEl"
            aria-hidden="true"
            class="pointer-events-none absolute inset-y-0 left-1.5 right-1.5 flex items-center overflow-hidden font-mono text-xs whitespace-pre"
          >
            <span v-for="(span, index) in highlightSegments" :key="index" :class="spanClass(span)">{{ span.text }}</span>
          </div>

          <!-- run + clear sit in the action row below the field -->
        </div>

      <!-- completion popup: anchored below the field; it may cover the
           action row for a moment — acting on those buttons implies
           this popup is already closed -->
      <div
        v-if="active"
        class="absolute left-0 top-full z-40 mt-1 w-72 rounded-md border border-border bg-popover/90 p-1 text-2xs shadow-2 backdrop-blur-md"
      >
          <div class="border-b border-border px-2 py-1 text-3xs text-muted-foreground">
            {{ t(session.afterColumn ? 'filter.operatorHeader' : 'filter.fieldHeader') }}
          </div>
          <div ref="listEl" class="max-h-56 overflow-auto">
            <!-- operator items (after a known column) -->
            <template v-if="session.afterColumn">
              <UiOptionRow
                v-for="(operator, index) in operatorMatches"
                :key="operator.insert"
                :data-index="index"
                :active="index === session.highlighted"
                @mousedown.left.prevent="pick(operator.insert, true)"
                @mousemove="hoverRow(index, $event)"
              >
                <span class="font-mono font-semibold">{{ operator.insert }}</span>
                <span class="ml-auto text-3xs text-muted-foreground">{{ t(operator.label) }}</span>
              </UiOptionRow>
            </template>
            <!-- column items -->
            <template v-else>
              <UiOptionRow
                v-for="(column, index) in columnMatches"
                :key="column.name"
                :data-index="index"
                :active="index === session.highlighted"
                @mousedown.left.prevent="pick(column.name)"
                @mousemove="hoverRow(index, $event)"
              >
                <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning-text" />
                <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
                <span
                  class="min-w-0 flex-1 truncate font-mono"
                  :class="column.is_primary ? 'font-semibold' : ''"
                  :title="column.name"
                >{{ column.name }}</span>
                <span
                  class="ml-auto max-w-[40%] shrink-0 truncate font-mono text-3xs text-muted-foreground"
                  :title="column.type"
                >{{ column.type }}</span>
              </UiOptionRow>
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
