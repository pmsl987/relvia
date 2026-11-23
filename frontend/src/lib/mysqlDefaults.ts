/**
 * The Default column's vocabulary: the states a bare literal cannot
 * spell, and the common default each type family reaches for. The
 * list suggests — free text stays, the server's plan is the only
 * validator. Dialect knowledge lives in lib, not in the grid.
 */

/** The reserved words — the two states plain text cannot say. NULL
 *  rides the grid's own null marker; the empty string rides its
 *  constant. */
export const DEFAULT_NULL_WORD = 'NULL'
export const DEFAULT_EMPTY_STRING_WORD = 'EMPTY STRING'

/** The draft default a committed Default cell carries: empty text and
 *  the NULL word stage null, the EMPTY STRING word stages the empty
 *  string, anything else is the literal itself. */
export function defaultFromCellText(text: string): string | null {
  const word = text.trim()
  if (word === '' || word === DEFAULT_NULL_WORD) return null
  if (word === DEFAULT_EMPTY_STRING_WORD) return ''
  return text
}

/** The Default cell's grid value for a draft default: the empty
 *  string's constant, null kept for the grid's marker on a nullable
 *  row and flattened to blank on a NOT NULL one (no default), the
 *  literal as itself. */
export function defaultCellValue(value: string | null, nullable: boolean): string | null {
  if (value === '') return DEFAULT_EMPTY_STRING_WORD
  if (value === null) return nullable ? null : ''
  return value
}

import { NUMERIC_TYPE_FAMILIES } from './mysqlTypes'

const STRING_LITERAL_FAMILIES = ['char', 'varchar', 'enum', 'set']
const TEMPORAL_FAMILIES = ['timestamp', 'datetime']

/** The Default cell's combobox vocabulary for a type text: the null
 *  word on a nullable row (a NOT NULL column cannot default to NULL —
 *  its empty input already means no default), then the family's common
 *  defaults — only the families that can legally carry them (a numeric
 *  column cannot default to the empty string; a TEXT family cannot
 *  carry a literal default at all). */
export function defaultOptionsForType(type: string, nullable: boolean): string[] {
  const family = type.trim().split(/[\s(]/)[0]?.toLowerCase() ?? ''
  const options = nullable ? [DEFAULT_NULL_WORD] : []
  if (STRING_LITERAL_FAMILIES.includes(family)) options.push(DEFAULT_EMPTY_STRING_WORD)
  if (TEMPORAL_FAMILIES.includes(family)) options.push('CURRENT_TIMESTAMP')
  if (NUMERIC_TYPE_FAMILIES.includes(family)) options.push('0')
  return options
}
