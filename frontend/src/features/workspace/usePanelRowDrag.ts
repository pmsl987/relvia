/**
 * Pointer drag-to-reorder for the column panel's rows — the tab
 * strip's vertical sibling (see useTabDrag): the grabbed row lifts
 * out of the list as a fixed ghost following the pointer (a ghost
 * overlapping rows reads as "picked up", not as a layout bug), the
 * slot it left renders as a placeholder, and the sibling rows
 * reflow around the placeholder via flex order — browser layout,
 * rows can never overlap. The slot follows the ghost's center
 * crossing sibling centers; release splices the order once and
 * settles the ghost into the slot. Near the list's edges it
 * auto-scrolls.
 */
import { nextTick, onBeforeUnmount, onDeactivated, ref, watch, type Ref } from 'vue'

const DRAG_THRESHOLD = 4
const EDGE = 28
const SCROLL_STEP = 8
const REFLOW_MS = 150
const SETTLE_MS = 150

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
  const draggingName = ref<string | null>(null)
  const insertBeforeIndex = ref<number | null>(null)
  const placeholderHeight = ref(0)

  let armedName = ''
  let armedY = 0
  let pointerY = 0
  let grabOffsetY = 0
  let scrollDir = 0
  let scrollFrame = 0
  let liftedEl: HTMLElement | null = null

  function rowElements(): HTMLElement[] {
    const list = listEl.value
    if (!list) return []
    return [...list.querySelectorAll<HTMLElement>('[data-col-name]')]
  }

  function draggedElement(): HTMLElement | null {
    const name = draggingName.value
    if (!name) return null
    return rowElements().find((el) => el.dataset.colName === name) ?? null
  }

  /** Fixed ghost pinned under the pointer — vertical only; the
   *  horizontal position stays where the row was grabbed. */
  function trackGhost(): void {
    if (liftedEl) liftedEl.style.top = pointerY - grabOffsetY + 'px'
  }

  function liftGhost(): void {
    const el = draggedElement()
    if (!el) return
    const rect = el.getBoundingClientRect()
    grabOffsetY = pointerY - rect.top
    placeholderHeight.value = rect.height
    el.style.position = 'fixed'
    el.style.top = rect.top + 'px'
    el.style.left = rect.left + 'px'
    el.style.width = rect.width + 'px'
    el.style.zIndex = '50'
    el.style.pointerEvents = 'none'
    liftedEl = el
    trackGhost()
  }

  function unlift(): void {
    const el = liftedEl
    if (!el) return
    el.style.position = ''
    el.style.top = ''
    el.style.left = ''
    el.style.width = ''
    el.style.zIndex = ''
    el.style.pointerEvents = ''
    liftedEl = null
  }

  /** The drop slot: the first row whose center sits below the
   *  pointer, else past the end. Viewport coordinates both sides —
   *  the list's own scrollTop never enters the comparison. The
   *  lifted row is skipped (fixed — not in the layout). */
  function updateInsertion(): void {
    const dragged = draggingName.value
    let before: number | null = null
    const rows = rowElements()
    for (let index = 0; index < rows.length; index++) {
      if (rows[index].dataset.colName === dragged) continue
      const rect = rows[index].getBoundingClientRect()
      if (pointerY < rect.top + rect.height / 2) {
        before = index
        break
      }
    }
    insertBeforeIndex.value = before
  }

  /** Slot changes reflow siblings via flex order (instant) — animate
   *  the shift with a FLIP: WAAPI replaces any in-flight animation,
   *  so rapid slot flips chain cleanly with no cleanup to race. */
  watch(insertBeforeIndex, async () => {
    if (!draggingName.value) return
    const rows = rowElements()
    const starts = rows.map((el) => el.getBoundingClientRect().top)
    await nextTick()
    rows.forEach((el, i) => {
      const dy = starts[i] - el.getBoundingClientRect().top
      if (!dy) return
      el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: REFLOW_MS, easing: 'ease' },
      )
    })
  })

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

  /** Splice once; the row order equals the placeholder layout, so
   *  only the ghost moves — sliding from its fixed position into
   *  the slot. */
  function settle(): void {
    const el = liftedEl
    const name = draggingName.value
    if (!el || !name) return
    const startTop = el.getBoundingClientRect().top
    onReorder(name, insertBeforeIndex.value)
    draggingName.value = null
    insertBeforeIndex.value = null
    unlift()
    void nextTick(() => {
      const dy = startTop - el.getBoundingClientRect().top
      if (!dy) return
      el.style.transition = `transform ${SETTLE_MS}ms ease`
      el.style.transform = `translateY(${dy}px)`
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          el.style.transform = ''
          el.addEventListener(
            'transitionend',
            () => {
              el.style.transition = ''
            },
            { once: true },
          )
        }),
      )
    })
  }

  function release(): void {
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', release)
    document.removeEventListener('keydown', onKeyDown)
    if (draggingName.value) {
      // The row's click (locate) must not fire after a real drag —
      // consume the synthesized click before it reaches the row. The
      // guard lasts exactly this input turn: the browser delivers the
      // synthesized click (when there is one) right after the mouseup
      // that ran this release, before any timer. A guard that outlived
      // the turn would eat the user's next click — this panel's
      // reset-order button then needed two presses.
      const swallow = (click: Event): void => click.stopPropagation()
      document.addEventListener('click', swallow, { capture: true })
      setTimeout(() => document.removeEventListener('click', swallow, true), 0)
      settle()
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
    unlift()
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
      liftGhost()
    }
    event.preventDefault()
    trackGhost()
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

  return { draggingName, insertBeforeIndex, placeholderHeight, onRowPointerDown }
}
