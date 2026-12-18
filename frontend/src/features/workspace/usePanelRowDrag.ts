/**
 * Pointer drag-to-reorder for the column panel's rows — the tab
 * strip's vertical sibling (useTabDrag, over the same reorder
 * factory). The slot follows the pointer against the row centers in
 * viewport coordinates — the list's own scrollTop never enters the
 * comparison.
 */
import type { Ref } from 'vue'
import { useReorderDrag } from './useReorderDrag'

export function usePanelRowDrag(
  listEl: Ref<HTMLElement | null>,
  onReorder: (name: string, beforeIndex: number | null) => void,
): {
  /** The row under drag; null while armed-only and after release. */
  draggingName: Ref<string | null>
  /** The placeholder's slot in rendered-row index space (before that
   *  row, the end when null). Null while no drag runs. */
  insertBeforeIndex: Ref<number | null>
  /** The lifted row's height — the placeholder keeps the slot open. */
  placeholderHeight: Ref<number>
  onRowPointerDown: (event: PointerEvent, name: string) => void
} {
  const drag = useReorderDrag({
    container: listEl,
    itemAttribute: 'data-col-name',
    axis: 'y',
    scrollStep: 8,
    ignoreSelector: '[data-row-action]',
    insertionOf: ({ pointer }) => {
      const list = listEl.value
      if (!list) return null
      const rows = [...list.querySelectorAll<HTMLElement>('[data-col-name]')]
      const dragged = drag.draggingId.value
      for (let index = 0; index < rows.length; index++) {
        if (rows[index].dataset.colName === dragged) continue // fixed — not in the layout
        const rect = rows[index].getBoundingClientRect()
        if (pointer < rect.top + rect.height / 2) return index
      }
      return null
    },
    onDrop: (name, insertBeforeIndex) => onReorder(name, insertBeforeIndex),
  })

  return {
    draggingName: drag.draggingId,
    insertBeforeIndex: drag.insertBeforeIndex,
    placeholderHeight: drag.placeholderSize,
    onRowPointerDown: drag.onPointerDown,
  }
}
