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
