/** The shared option-row shape: the walkable row of the Combobox
 *  option lists (the FilterBar completion, the search panel) —
 *  full-width, inset, `px-2 py-1`. The accent fill keys off
 *  `data-highlighted`, which the primitive stamps on the row the walk
 *  or the pointer points at, so one class covers both paths. Press
 *  handling stays with the host (the hosts differ by interaction
 *  model); the two callers may not drift apart on the bound combo,
 *  the way the menu card may not (menuSurface.ts). */
export const OPTION_ROW_CLASS =
  'flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left outline-none data-[highlighted]:bg-accent'

/** The shared group-header shape of the option lists (design.md 浮层). */
export const OPTION_HEADER_CLASS = 'px-2 py-1 text-3xs text-muted-foreground'

/**
 * A list scrolling under a stationary cursor makes Chromium fire
 * pointermove events with the unchanged coordinates; if they reach
 * the primitive's hover highlight, the keyboard walk loses its row to
 * whatever now sits under the pointer (the down-arrow bounce). The
 * capture handler drops those repeats before the rows see them, so
 * the primitive's highlight-on-hover only answers real moves.
 */
export function useListHoverGuard(): (event: PointerEvent) => void {
  let lastX = -1
  let lastY = -1
  return (event: PointerEvent): void => {
    if (event.clientX === lastX && event.clientY === lastY) {
      event.stopPropagation()
      return
    }
    lastX = event.clientX
    lastY = event.clientY
  }
}
