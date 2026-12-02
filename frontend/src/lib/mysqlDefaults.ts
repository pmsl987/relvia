/**
 * The Default column's states and their channels: a typed text commits
 * as the literal itself, the two-quote spelling commits as the empty
 * string, an empty commit clears the default, and the cell paints each
 * state as its SQL text. Dialect knowledge lives in lib, not in the
 * grid.
 */

/** The Default cell's value for a draft default — the state's SQL
 *  text: null keeps the grid's NULL marker, the empty string paints
 *  the two-quote literal, anything else as itself. No state shares
 *  another's text; blank is no state's text. */
export function defaultCellText(value: string | null): string | null {
  if (value === '') return "''"
  return value
}

/** The draft default a committed Default cell carries: an empty text
 *  clears the default, the two-quote spelling is the empty string,
 *  anything else is the literal itself. */
export function defaultFromCellText(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  if (trimmed === "''") return ''
  return text
}
