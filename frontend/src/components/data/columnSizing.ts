import type { ResultColumn } from '@/features/workspace/tableQuery'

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
