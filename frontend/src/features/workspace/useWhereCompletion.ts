/**
 * WHERE-input completion session: the popup's state (fragment,
 * highlight, stage flags), the two suggestion stages (columns, then
 * operators after a known one), and their keyboard consumption. The
 * host owns the text, the input element, and what "run" means.
 */
import { computed, reactive, watch, nextTick, type Ref } from 'vue'
import { insideStringLiteral } from './whereParser'
import type { ColumnMeta } from '@/features/schema-tree/schemaTree'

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

const OPERATOR_KEYWORDS = new Set([
  'AND', 'OR', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'IS', 'NULL', 'SELECT', 'ON',
])

export function useWhereCompletion(options: {
  /** The draft text completions splice into. */
  draft: Ref<string>
  /** The host input — caret position and focus after a pick. */
  inputEl: Ref<HTMLInputElement | null>
  /** The popup list element, for highlight scroll-follow. */
  listEl: Ref<HTMLElement | null>
  /** Column metadata of the table (suggestions + existence check). */
  columns: Ref<ColumnMeta[]>
  /** Enter outside the popup runs the query. */
  onRun: () => void
}) {
  const { draft, inputEl, listEl, columns, onRun } = options

  /** Completion session state — one concept, one shape (the popup's
   *  word fragment, keyboard highlight, and stage flags change
   *  together). */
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

  // The popup list is queried by data-index after patch, NOT via a
  // per-item :ref — when the highlight moves, the old item's ref
  // unbind fires fn(null) AFTER the new item's bind when moving up,
  // nulling the value and silently killing the scroll.
  watch(
    () => completion.highlighted,
    () => {
      listEl.value
        ?.querySelector<HTMLElement>(`[data-index="${completion.highlighted}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    },
    { flush: 'post' },
  )

  const columnSet = computed(() => new Set(columns.value.map((column) => column.name)))

  /** Operator stage: caret right after a KNOWN column with no operator
   *  between that column and the caret (a bare word after an operator
   *  is a value being typed — no suggestions there). */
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
    if (completion.forceOpen) return columns.value
    if (word === '') return []
    return columns.value.filter((column) => column.name.toLowerCase().includes(word))
  })

  /** Suggestions are up (and their keys are theirs to take). */
  const active = computed(
    () =>
      !completion.inValue &&
      (completion.afterColumn ? operatorMatches.value.length : columnMatches.value.length) > 0,
  )

  /** Identifier fragment under the caret; off inside string literals. */
  function sync(event: Event): void {
    const el = event.target as HTMLInputElement
    const caret = el.selectionStart ?? 0
    const before = el.value.slice(0, caret)
    const inString = insideStringLiteral(before)
    const word = inString ? '' : /[`]?[A-Za-z_][A-Za-z0-9_]*$/.exec(before)?.[0] ?? ''
    completion.word = word
    if (word !== '') completion.forceOpen = false
    const prefix = before.slice(0, caret - word.length).trimEnd()
    // A fragment right after an operator/comma/LIKE/IN/BETWEEN is a
    // VALUE being typed — suggesting columns there is noise, not help.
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
  function onFocus(event: FocusEvent): void {
    const el = event.target as HTMLInputElement
    if (el.value === '') {
      completion.forceOpen = true
      completion.word = ''
      completion.highlighted = -1
    } else {
      sync(event)
    }
  }

  /** Close the suggestion popup — leaving or committing the input ends
   *  the session (Esc, blur, run, complete, text injection). */
  function reset(): void {
    completion.word = ''
    completion.forceOpen = false
    completion.afterColumn = false
  }

  /** Splice the pick over the typed fragment, then park the caret. */
  function pick(name: string, isOperator = false): void {
    const el = inputEl.value
    if (!el || (completion.word === '' && !completion.forceOpen && !isOperator)) return
    const caret = el.selectionStart ?? 0
    // An operator picked with a fragment active (BETW → BETWEEN) must
    // replace the fragment, not append after it.
    const start = caret - completion.word.length
    const inserted = isOperator ? name + ' ' : name
    reset()
    draft.value = draft.value.slice(0, start) + inserted + draft.value.slice(caret)
    void nextTick(() => {
      el.focus()
      const after = start + inserted.length
      el.setSelectionRange(after, after)
    })
  }

  function onKeydown(event: KeyboardEvent): void {
    if (active.value) {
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
      // With nothing highlighted (fresh focus popup), Enter falls
      // through to run and Tab keeps its native focus move.
      if (completion.highlighted >= 0 && (event.key === 'Tab' || event.key === 'Enter')) {
        event.preventDefault()
        const picked = completion.afterColumn
          ? operatorMatches.value[completion.highlighted]!.insert
          : columnMatches.value[completion.highlighted]!.name
        // Accept only when it would change the text — a fully typed
        // name means Enter wants to RUN, not "complete" into itself.
        if (picked !== completion.word) {
          if (completion.afterColumn) pick(picked, true)
          else pick(picked)
        } else {
          onRun()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        reset()
        return
      }
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      onRun()
    }
  }

  return { completion, active, operatorMatches, columnMatches, sync, onFocus, reset, pick, onKeydown }
}
