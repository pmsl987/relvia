import type { BinaryValue } from '@/api/query'
import type { NullStyle } from '@/stores/settings'

/** The grid's NULL/absence display contract: an explicit null follows
 *  the user's NULL style; an undefined cell is untouched (the insert
 *  grid's unstaged cell) — it renders empty, never as the NULL
 *  marker. */

/** An explicit NULL; absence (undefined) is not one. */
export function isNull(value: unknown): boolean {
  return value === null
}

export function cellDisplay(value: unknown, nullStyle: NullStyle): string {
  if (value === undefined) return ''
  if (value === null) return nullStyle === 'empty' ? '' : 'NULL'
  if (value === '') return ''
  return String(value)
}

/** Whether a value is a binary cell marker (the wire's length marker,
 *  never the bytes). */
export function isBinaryValue(value: unknown): value is BinaryValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { binary?: unknown }).binary === 'number'
  )
}

/** The read-only placeholder a binary cell renders — and copies — as. */
export function binaryLabel(value: BinaryValue): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value.binary
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  const rounded = unit === 0 || size >= 10 ? Math.round(size) : Math.round(size * 10) / 10
  return `(binary ${rounded} ${units[unit]})`
}
