/**
 * Column fill: one value staged into every loaded row of a column —
 * a buffer batch, the database still knows nothing. While a fill is
 * pending the loaded range is frozen (appending rows would mix
 * filled and unfilled rows under one column); the host gates its
 * infinite scroll on that. Two entries open the editor: the header
 * menu's item (empty field, value selected — typing replaces it
 * wholesale) and a typed keystroke on a selected column (the stroke
 * as the first character, caret at its end).
 */
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import UiInput from '@/components/ui/UiInput.vue'
import { useTableEdit } from './useTableEdit'

export function useColumnFill(
  context: () => {
    loadedCount: number
    edit: ReturnType<typeof useTableEdit>
    toCellValue: (text: string, column: string) => string | null
  },
) {
  const fillMenu = ref<{ x: number; y: number; column: string } | null>(null)
  const fillValue = ref('')
  // Component ref: the underlying element rides its exposed inputEl.
  const fillInput = useTemplateRef<InstanceType<typeof UiInput>>('fillInput')
  const fillEditMenu = ref<{ x: number; y: number } | null>(null)
  const filledColumns = ref<Set<string>>(new Set())

  /** Focus the freshly mounted editor, caret per entry mode. The
   *  popover mounts invisible until it measures itself; focusing
   *  before that silently fails (hidden elements refuse focus), so
   *  wait a frame past the mount flush. */
  function focusEditor(caretToEnd: boolean): void {
    void nextTick(() =>
      requestAnimationFrame(() => {
        const input = fillInput.value?.inputEl
        if (!input) return
        input.focus()
        if (caretToEnd) input.setSelectionRange(input.value.length, input.value.length)
        else input.select()
      }),
    )
  }

  /** The header menu's entry: empty field, the value selected — the
   *  next typing replaces it wholesale. */
  function openMenuEntry(x: number, y: number, column: string): void {
    fillValue.value = ''
    fillMenu.value = { x, y, column }
    focusEditor(false)
  }

  /** Typed entry (column selected, keystroke): the stroke is the
   *  fill editor's first character, caret at its end. */
  function openKeystroke(payload: { key: string; column: string; x: number; y: number }): void {
    fillValue.value = payload.key
    fillMenu.value = { x: payload.x, y: payload.y, column: payload.column }
    focusEditor(true)
  }

  function applyFill(): void {
    const column = fillMenu.value?.column
    const { loadedCount, edit, toCellValue } = context()
    if (!column || loadedCount === 0) return
    edit.stageColumn(column, toCellValue(fillValue.value, column), loadedCount)
    filledColumns.value = new Set(filledColumns.value).add(column)
    fillMenu.value = null
  }

  // The buffer emptying (revert, successful apply) ends the freeze
  // and the header badges. Pending rows, not buffer size: a staged
  // delete must also end the freeze honestly.
  watch(
    () => context().edit.pending.value.rows,
    (rows) => {
      if (rows === 0) filledColumns.value = new Set()
    },
  )

  /** While a fill is pending, the loaded range stays frozen. */
  const loadFrozen = computed(() => filledColumns.value.size > 0)

  return {
    fillMenu,
    fillValue,
    fillInput,
    fillEditMenu,
    filledColumns,
    loadFrozen,
    openMenuEntry,
    openKeystroke,
    applyFill,
  }
}
