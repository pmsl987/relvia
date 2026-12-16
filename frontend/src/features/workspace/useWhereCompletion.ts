/**
 * WHERE-input completion session: the popup's state (fragment, stage
 * flags), the two suggestion stages (columns, then operators after a
 * known one), and the splice a pick performs. The keyboard walk —
 * arrows, Home/End, the walk's Enter, the Esc dismissal, hover — is
 * the Combobox primitive's; the session keeps the keys the primitive
 * leaves to the host (Tab completion, Enter-run with the popup
 * closed). The host owns the text, the input element, and what "run"
 * means.
 */
import { computed, reactive, nextTick, type Ref } from 'vue'
import { insideStringLiteral } from './whereParser'
import type { ColumnMeta } from '@/api/metadata'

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
  /** The value the walk's cursor sits on (the Combobox highlight
   *  event); Tab completion resolves against it. */
  highlighted: Ref<string | null>
  /** Column metadata of the table (suggestions + existence check). */
  columns: Ref<ColumnMeta[]>
  /** Enter outside the popup runs the query. */
  onRun: () => void
  /** A splice just replaced DOM text under the host's field — the
   *  host ends any IME composition regime it killed (see FilterBar). */
  onSplice?: () => void
}) {
  const { draft, inputEl, highlighted, columns, onRun, onSplice } = options

  /** Completion session state — one concept, one shape (the popup's
   *  word fragment and stage flags change together; the walk cursor
   *  lives in the primitive). */
  const completion = reactive({
    /** Identifier fragment under the caret ('' while inside strings). */
    word: '',
    /** Focus-on-empty opened the full column list. */
    forceOpen: false,
    /** Caret right after a known column → operator suggestions. */
    afterColumn: false,
    /** Caret in a value position (after = / , / LIKE / IN / BETWEEN). */
    inValue: false,
  })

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

  /** First focus on an empty input opens the full column list — the
   *  walk highlights its first row; what Enter does with it is the
   *  host's call (FilterBar's onColumnSelect). */
  function onFocus(event: FocusEvent): void {
    const el = event.target as HTMLInputElement
    if (el.value === '') {
      completion.forceOpen = true
      completion.word = ''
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
    onSplice?.()
    void nextTick(() => {
      el.focus()
      const after = start + inserted.length
      el.setSelectionRange(after, after)
    })
  }

  /** The keys the primitive leaves to the session. Tab completes the
   *  cursor's suggestion instead of leaving the field; Enter runs
   *  whenever the walk has no cursor row (popup closed, or the pointer
   *  left and cleared it) — the primitive's Enter needs a cursor and
   *  lands in the row's select handler otherwise. The walk's own Enter
   *  preventDefaults the keydown before it selects, so a key it
   *  already consumed never reaches this fallback as a run. */
  function onKeydown(event: KeyboardEvent): void {
    if (
      event.key === 'Enter' &&
      !event.defaultPrevented &&
      (!active.value || highlighted.value === null)
    ) {
      event.preventDefault()
      onRun()
      return
    }
    if (event.key === 'Tab' && active.value) {
      const picked = completion.afterColumn
        ? operatorMatches.value.find((operator) => operator.insert === highlighted.value)?.insert
        : columnMatches.value.find((column) => column.name === highlighted.value)?.name
      if (picked === undefined) return // no cursor — Tab keeps its native focus move
      event.preventDefault()
      // Accept only when it would change the text — a fully typed
      // name means the key wants to RUN, not "complete" into itself.
      if (picked !== completion.word) {
        pick(picked, completion.afterColumn)
      } else {
        onRun()
      }
    }
  }

  return { completion, active, operatorMatches, columnMatches, sync, onFocus, reset, pick, onKeydown }
}
