/**
 * Pointer drag-to-reorder for the tab strip, browser style: the grabbed
 * tab lifts out of the strip as a fixed ghost following the pointer (a
 * ghost overlapping tabs reads as "picked up", not as a layout bug),
 * while a plain-width placeholder in the strip holds the drop slot open.
 * Siblings reflow around the placeholder via flex order — browser
 * layout, so strip tabs can never overlap each other — and the reflow
 * animates as a FLIP slide. The slot follows the ghost's center
 * crossing sibling centers; release splices the array once and settles
 * the ghost into the slot. Near the strip edges the strip auto-scrolls.
 */
import { nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

const DRAG_THRESHOLD = 4
const EDGE = 28
const SCROLL_STEP = 16
const SETTLE_MS = 150
const REFLOW_MS = 150

export function useTabDrag(tabStrip: Ref<HTMLElement | null>): {
  draggingTabId: Ref<string | null>
  /** Placeholder slot, in insert-before index space. */
  insertBefore: Ref<number>
  placeholderWidth: Ref<number>
  onTabPointerDown: (event: PointerEvent, tabId: string) => void
} {
  const workspace = useWorkspaceStore()

  /** The actively dragged tab; null while armed-only. */
  const draggingTabId = ref<string | null>(null)
  const insertBefore = ref(0)
  const placeholderWidth = ref(0)

  let armedTabId = ''
  let armedX = 0
  let pointerX = 0
  let grabOffset = 0
  let ghostWidth = 0
  let fromIndex = 0
  let scrollDir = 0
  let scrollFrame = 0

  function tabElements(): HTMLElement[] {
    const strip = tabStrip.value
    if (!strip) return []
    return [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
  }

  function draggedElement(): HTMLElement | null {
    const strip = tabStrip.value
    const id = draggingTabId.value
    if (!strip || !id) return null
    return strip.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)
  }

  /** Fixed ghost pinned under the pointer. */
  function trackGhost(): void {
    const el = draggedElement()
    if (!el) return
    el.style.left = pointerX - grabOffset + 'px'
  }

  function liftGhost(): void {
    const el = draggedElement()
    if (!el) return
    const rect = el.getBoundingClientRect()
    grabOffset = pointerX - rect.left
    ghostWidth = rect.width
    placeholderWidth.value = rect.width
    el.style.position = 'fixed'
    el.style.top = rect.top + 'px'
    // The strip's stretch sizing is gone once fixed (fixed items leave
    // the flex layout) — pin the lifted height or the ghost collapses
    // to its text line.
    el.style.height = rect.height + 'px'
    el.style.width = ghostWidth + 'px'
    el.style.zIndex = '50'
    el.style.pointerEvents = 'none'
    trackGhost()
  }

  /** Drop slot: the ghost's center against sibling centers in the
   *  current (placeholder-inclusive) layout. */
  function updateInsertion(): void {
    const strip = tabStrip.value
    const ghost = draggedElement()
    if (!strip || !ghost) return
    const base = strip.getBoundingClientRect().left - strip.scrollLeft
    const ghostCenter = pointerX - grabOffset + ghostWidth / 2
    const tabs = tabElements()
    let before = tabs.length
    // Chrome-style anticipation: the slot flips a third of a tab before
    // the geometric 50% — siblings step over while the intent is
    // forming, not after it's proven. The lead applies to every
    // comparison, so both directions anticipate equally.
    const lead = ghostWidth / 3
    for (let i = 0; i < tabs.length; i++) {
      if (tabs[i] === ghost) continue // fixed — not in the layout
      if (ghostCenter < base + tabs[i].offsetLeft + tabs[i].offsetWidth / 2 + lead) {
        before = i
        break
      }
    }
    insertBefore.value = before
  }

  /** Slot changes reflow siblings via flex order (instant) — animate the
   *  shift with a FLIP: WAAPI replaces any in-flight animation, so rapid
   *  slot flips chain cleanly with no cleanup to race. */
  watch(insertBefore, async () => {
    if (!draggingTabId.value) return
    const tabs = tabElements()
    const starts = tabs.map((el) => el.getBoundingClientRect().left)
    await nextTick()
    tabs.forEach((el, i) => {
      const dx = starts[i] - el.getBoundingClientRect().left
      if (!dx) return
      el.animate(
        [{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }],
        { duration: REFLOW_MS, easing: 'ease' },
      )
    })
  })

  function autoScrollStep(): void {
    const strip = tabStrip.value
    if (!scrollDir || !draggingTabId.value || !strip) {
      scrollFrame = 0
      return
    }
    strip.scrollLeft += scrollDir * SCROLL_STEP
    updateInsertion()
    scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  function updateAutoScroll(): void {
    const strip = tabStrip.value
    if (!strip) return
    const rect = strip.getBoundingClientRect()
    const dir =
      pointerX < rect.left + EDGE ? -1 : pointerX > rect.right - EDGE ? 1 : 0
    if (dir === scrollDir) return
    scrollDir = dir
    if (dir && !scrollFrame) scrollFrame = requestAnimationFrame(autoScrollStep)
  }

  /** Splice once; the array order equals the placeholder layout, so only
   *  the ghost moves — sliding from its fixed position into the slot. */
  function settle(): void {
    const id = draggingTabId.value
    const el = draggedElement()
    if (!id || !el) return
    const startLeft = el.getBoundingClientRect().left
    workspace.moveTab(id, insertBefore.value)
    draggingTabId.value = null
    el.style.position = ''
    el.style.top = ''
    el.style.height = ''
    el.style.left = ''
    el.style.width = ''
    el.style.zIndex = ''
    el.style.pointerEvents = ''
    void nextTick(() => {
      const dx = startLeft - el.getBoundingClientRect().left
      if (!dx) return
      el.style.transition = `transform ${SETTLE_MS}ms ease`
      el.style.transform = `translateX(${dx}px)`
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

  function onPointerMove(event: PointerEvent): void {
    pointerX = event.clientX
    if (!draggingTabId.value) {
      if (Math.abs(pointerX - armedX) < DRAG_THRESHOLD) return
      const tabs = tabElements()
      fromIndex = tabs.findIndex((el) => el.dataset.tabId === armedTabId)
      if (fromIndex < 0) return
      draggingTabId.value = armedTabId
      insertBefore.value = fromIndex + 1 // placeholder starts in the tab's own slot
      document.body.dataset.cursorLock = '1'
      document.body.style.cursor = 'grabbing'
      liftGhost()
    }
    event.preventDefault()
    trackGhost()
    updateInsertion()
    updateAutoScroll()
  }

  function endDrag(): void {
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerup', endDrag)
    if (draggingTabId.value) {
      settle()
      delete document.body.dataset.cursorLock
      document.body.style.cursor = ''
      scrollDir = 0
      if (scrollFrame) cancelAnimationFrame(scrollFrame)
      scrollFrame = 0
      workspace.persist()
    }
    armedTabId = ''
  }

  onBeforeUnmount(endDrag)

  function onTabPointerDown(event: PointerEvent, tabId: string): void {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('[data-tab-close]')) return
    armedTabId = tabId
    armedX = event.clientX
    pointerX = event.clientX
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', endDrag)
  }

  return { draggingTabId, insertBefore, placeholderWidth, onTabPointerDown }
}
