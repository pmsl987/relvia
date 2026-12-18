import type { GridColumn } from './contract'

/** Grid geometry shared by the data grid and its dialog-sized consumers. */
export const ROW_HEIGHT = 28
export const MIN_COLUMN_WIDTH = 60

/** The display projection: the pinned-first, ordered, unhidden
 *  columns with each one's raw index — what the eye sees. The paste
 *  wiring resolves fields against the buffer through the raw index. */
export function orderedDisplayColumns(
  columns: GridColumn[],
  order: string[] | null,
  hidden: Set<string>,
  pinned: Set<string>,
): Array<{ column: GridColumn; index: number }> {
  const ordered = pinnedFirst(applyOrder(columns, order), hidden, pinned)
  const indexByName = new Map(columns.map((column, index) => [column.name, index]))
  return ordered.map((column) => ({ column, index: indexByName.get(column.name) ?? 0 }))
}

/** Column width by data type: text wide, numbers narrow. */
export function columnWidth(column: GridColumn): number {
  const type = column.type.toUpperCase()
  if (type.includes('CHAR') || type.includes('TEXT') || type.includes('JSON')) return 200
  if (type.includes('DATETIME') || type.includes('TIMESTAMP')) return 165
  if (type.includes('DATE')) return 110
  if (type === 'BIGINT' || type.includes('DECIMAL')) return 130
  return 100
}

/** Prefix-sum column edges: entry i is the left edge of column i. */
export function columnOffsets(widths: number[]): number[] {
  const offsets = [0]
  for (let index = 0; index < widths.length; index++) {
    offsets.push(offsets[index] + widths[index])
  }
  return offsets
}

/** The grid's display order: pinned columns lead the pane (in table
 *  order — a pin pulls a column out, it never reorders the survivors),
 *  the rest keep table order. Hidden names leave entirely; pin names
 *  the table no longer carries are ignored. */
export function pinnedFirst<T extends { name: string }>(
  columns: T[],
  hidden: Set<string>,
  pinned: Set<string>,
): T[] {
  const pane: T[] = []
  const scrolled: T[] = []
  for (const column of columns) {
    if (hidden.has(column.name)) continue
    ;(pinned.has(column.name) ? pane : scrolled).push(column)
  }
  return [...pane, ...scrolled]
}

/** A caller-supplied column order: the names reorder, columns the
 *  order no longer carries (fresh from the server) keep table order
 *  at the tail, stale names are ignored. Null means table order —
 *  the identity, same reference. Applied below pinnedFirst, so pins
 *  partition whatever order the user arranged. */
export function applyOrder<T extends { name: string }>(
  columns: T[],
  order: string[] | null,
): T[] {
  if (!order) return columns
  const byName = new Map(columns.map((column) => [column.name, column]))
  const picked: T[] = []
  for (const name of order) {
    const column = byName.get(name)
    if (!column) continue
    byName.delete(name)
    picked.push(column)
  }
  return [...picked, ...columns.filter((column) => byName.has(column.name))]
}

/** Keep a stored order honest across a metadata turn: names the
 *  table dropped leave, columns the order never saw join in table
 *  order at the tail. Null (table order) stays null. */
export function reconcileOrder(
  order: string[] | null,
  columns: { name: string }[],
): string[] | null {
  if (!order) return null
  const names = new Set(columns.map((column) => column.name))
  const kept = order.filter((name) => names.has(name))
  const keptSet = new Set(kept)
  for (const column of columns) {
    if (!keptSet.has(column.name)) kept.push(column.name)
  }
  return kept
}

/** The insertion slot a header drop targets within one region (the
 *  pane or the scrolled range — a drag never crosses regions): the
 *  first slot whose midpoint the pointer crossed, the region's end
 *  when it crossed none. `offsets` are the shared prefix-sum edges. */
export function insertionSlot(offsets: number[], x: number, start: number, end: number): number {
  for (let slot = start; slot < end; slot++) {
    if (x < (offsets[slot] + offsets[slot + 1]) / 2) return slot
  }
  return end
}

/** The column window [start, end) covering the viewport at a scroll
 *  position, padded by `overscan` columns on each side. With column
 *  virtualization the render cost is bound to this window, not to the
 *  total column count. */
export function visibleColumnRange(
  offsets: number[],
  scrollLeft: number,
  viewportWidth: number,
  overscan: number,
): { start: number; end: number } {
  const count = offsets.length - 1
  if (count === 0) return { start: 0, end: 0 }
  /** Smallest column index whose right edge is past x. */
  const firstPast = (x: number): number => {
    let low = 0
    let high = count
    while (low < high) {
      const mid = (low + high) >> 1
      if (offsets[mid + 1] > x) high = mid
      else low = mid + 1
    }
    return low
  }
  const start = Math.max(0, firstPast(scrollLeft) - overscan)
  const end = Math.min(count, firstPast(scrollLeft + viewportWidth) + 1 + overscan)
  return { start, end }
}

/** The scrolled window under a frozen prefix: the pinned pane occludes
 *  the first `frozen` column widths of the scrollport, so the visible
 *  range runs [scrollLeft + paneWidth, scrollLeft + viewportWidth].
 *  Slots below `frozen` are never returned — the pane renders them
 *  unconditionally, not through the window. */
export function scrolledColumnRange(
  offsets: number[],
  scrollLeft: number,
  viewportWidth: number,
  frozen: number,
  overscan: number,
): { start: number; end: number } {
  const pane = offsets[frozen] ?? 0
  const width = viewportWidth - pane
  // A pane wider than the viewport leaves nothing to scroll — the
  // plain window would still pad one straddling column in.
  if (width <= 0) return { start: frozen, end: frozen }
  const window = visibleColumnRange(offsets, scrollLeft + pane, width, overscan)
  return {
    start: Math.max(window.start, frozen),
    end: Math.max(window.end, frozen),
  }
}
