/**
 * Pointer drag-to-reorder for the column panel's rows — the tab
 * strip's vertical sibling (see useTabDrag). The grabbed row stays
 * in place, dimmed by the template; a fixed ghost follows the
 * pointer; a 2px line marks the drop slot as the pointer crosses
 * row centers. Release reports the slot in rendered-row index space
 * — the caller owns the actual order array. Near the list's
 * top/bottom edges the list auto-scrolls.
 */
import { onBeforeUnmount, onDeactivated, ref, type Ref } from 'vue'

const DRAG_THRESHOLD = 4
const EDGE = 28
const SCROLL_STEP = 8

export function usePanelRowDrag(
  listEl: Ref<HTMLElement | null>,
  onReorder: (name: string, beforeIndex: number | null) => void,
): {
  /** The row under drag; null while armed-only and after release. */
  draggingName: Ref<string | null>
  /** The drop slot as a rendered-row index (before that row), null
   *  past the last row. Null while no drag runs. */
  insertBeforeIndex: Ref<number | null>
  /** Pointer position for the template's ghost. */
  ghostX: Ref<number>
  ghostY: Ref<number>
  onRowPointerDown: (event: PointerEvent, name: string) => void
} {
  const draggingName = ref<string | null>(null)
  const insertBeforeIndex = ref<number | null>(null)
  const ghostX = ref(0)
  const ghostY = ref(0)

  let armedName = ''
  let armedY = 0
  let pointerY = 0
  let scrollDir = 0
  let scrollFrame = 0

  function rowElements(): HTMLElement[] {
    const list = listEl.value
    if (!list) return []
    return [...list.querySelectorAll<HTMLElement>('[data-col-name]')]
  }

  /** The drop slot: the first row whose center sits below the
   *  pointer, else past the end. Viewport coordinates both sides —
   *  the list's own scrollTop never enters the comparison. */
  function updateInsertion(): void {
    const rows = rowElements()
    let before: number | null = null
    for (let index = 0; index < rows.length; index++) {
      const rect = rows[index].getBoundingClientRect()
      if (pointerY < rect.top + rect.height / 2) {
        before = index
        break
      }
    }
    insertBeforeIndex.value = before
  }

  function autoScrollStep(): void {
    const list = listEl.value
    if (!scrollDir || !draggingName.value || !list) {
      scrollFrame = 0
      return
    }
    list.scrollTop += scrollDir * SCROLL_STEP
    updateInsertion()
    scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  function updateAutoScroll(): void {
    const list = listEl.value
    if (!list) return
    const rect = list.getBoundingClientRect()
    const dir =
      pointerY < rect.top + EDGE ? -1 : pointerY > rect.bottom - EDGE ? 1 : 0
    if (dir === scrollDir) return
    scrollDir = dir
    if (dir && !scrollFrame) scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  function release(): void {
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', release)
    document.removeEventListener('keydown', onKeyDown)
    if (draggingName.value) {
      // The row's click (locate) must not fire after a real drag —
      // swallow the synthesized click before it reaches the row.
      document.addEventListener(
        'click',
        (click) => click.stopPropagation(),
        { capture: true, once: true },
      )
      onReorder(draggingName.value, insertBeforeIndex.value)
      draggingName.value = null
      insertBeforeIndex.value = null
      delete document.body.dataset.cursorLock
      document.body.style.cursor = ''
      scrollDir = 0
      if (scrollFrame) cancelAnimationFrame(scrollFrame)
      scrollFrame = 0
    }
    armedName = ''
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    draggingName.value = null
    insertBeforeIndex.value = null
    release()
  }

  function onPointerMove(event: PointerEvent): void {
    pointerY = event.clientY
    if (!draggingName.value) {
      if (Math.abs(pointerY - armedY) < DRAG_THRESHOLD) return
      draggingName.value = armedName
      insertBeforeIndex.value = null
      document.body.dataset.cursorLock = '1'
      document.body.style.cursor = 'grabbing'
    }
    event.preventDefault()
    ghostX.value = event.clientX
    ghostY.value = event.clientY
    updateInsertion()
    updateAutoScroll()
  }

  function onRowPointerDown(event: PointerEvent, name: string): void {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('[data-row-action]')) return
    armedName = name
    armedY = event.clientY
    pointerY = event.clientY
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', release)
    document.addEventListener('keydown', onKeyDown)
  }

  // The drag cannot survive a deactivation (KeepAlive tab switch).
  onDeactivated(release)
  onBeforeUnmount(release)

  return { draggingName, insertBeforeIndex, ghostX, ghostY, onRowPointerDown }
}
