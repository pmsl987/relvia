import type { ResultColumn } from '@/api/query'

/** Grid geometry shared by the data grid and its dialog-sized consumers. */
export const ROW_HEIGHT = 28
export const MIN_COLUMN_WIDTH = 60

/** Column width by data type: text wide, numbers narrow. */
export function columnWidth(column: ResultColumn): number {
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

/** Cell range → pixel rectangle. Rows are fixed-height; column edges
 *  come from the full prefix-sum (not just the rendered window), so
 *  the box is exact even past the virtualized edges. `shownIndexes`
 *  maps layout slots to data-column indexes; hidden columns inside
 *  the range are spanned, not skipped, and a fully hidden range
 *  returns null. The range must already be normalized (r1≤r2, c1≤c2). */
export function rangeBounds(
  range: { r1: number; r2: number; c1: number; c2: number },
  shownIndexes: number[],
  offsets: number[],
  widths: number[],
): { left: number; top: number; width: number; height: number } | null {
  let left = Infinity
  let right = -Infinity
  for (let slot = 0; slot < shownIndexes.length; slot++) {
    const index = shownIndexes[slot]
    if (index >= range.c1 && index <= range.c2) {
      left = Math.min(left, offsets[slot])
      right = Math.max(right, offsets[slot] + widths[slot])
    }
  }
  if (right < 0) return null
  return {
    left,
    top: range.r1 * ROW_HEIGHT,
    width: right - left,
    height: (range.r2 - range.r1 + 1) * ROW_HEIGHT,
  }
}
