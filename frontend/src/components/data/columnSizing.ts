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
