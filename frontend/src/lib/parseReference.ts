/** Reference text parsing: the reference cell's free text —
 *  `customers(id, tenant_id)` — into its table and column list. The
 *  server re-judges against the catalog (the plan's conflict codes
 *  carry the phrasing); this parser only routes the text onto the
 *  wire, and fails soft: an unparsable text yields null so the draft
 *  keeps it and the plan explains the problem. The parse/compose pair
 *  mirrors lib/parseIndexParts.
 */

export interface ReferenceInput {
  table: string
  columns: string[]
}

/** Parse one reference text. Returns null when the shape is not
 *  `table(col, col)` — the caller keeps the raw text. */
export function parseReferenceText(text: string): ReferenceInput | null {
  const trimmed = text.trim()
  const open = trimmed.indexOf('(')
  if (open <= 0 || !trimmed.endsWith(')')) return null
  const table = trimmed.slice(0, open).trim()
  if (!/^[A-Za-z0-9_$]+$/.test(table) && !(table.startsWith('`') && table.endsWith('`'))) {
    return null
  }
  const inner = trimmed.slice(open + 1, -1)
  const columns: string[] = []
  // No empty-token filter before the judgment: `customers(,id)` and
  // `customers(id,,b)` fail soft like any other unparsable shape.
  for (const token of splitTopLevel(inner)) {
    const column = token.trim()
    // A quoted identifier goes over the wire unquoted (the server
    // re-quotes); any other non-identifier shape is not a column
    // reference.
    if (column.startsWith('`') && column.endsWith('`') && column.length >= 2) {
      columns.push(column.slice(1, -1))
    } else if (/^[A-Za-z0-9_$]+$/.test(column)) {
      columns.push(column)
    } else {
      return null
    }
  }
  if (columns.length === 0) return null
  return { table: table.startsWith('`') ? table.slice(1, -1) : table, columns }
}

/** Compose part rows back into the reference text — the parse's
 *  inverse (the popover composes through this on every edit). */
export function composeReferenceText(reference: ReferenceInput): string {
  return `${reference.table}(${reference.columns.join(', ')})`
}

/** Split on commas outside parentheses and single-quoted strings. */
function splitTopLevel(text: string): string[] {
  const tokens: string[] = []
  let current = ''
  let depth = 0
  let inQuote = false
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]
    if (inQuote) {
      current += ch
      if (ch === "'") inQuote = false
      continue
    }
    if (ch === "'") {
      inQuote = true
      current += ch
      continue
    }
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      tokens.push(current)
      current = ''
      continue
    }
    current += ch
  }
  tokens.push(current)
  return tokens.map((token) => token.trim())
}
