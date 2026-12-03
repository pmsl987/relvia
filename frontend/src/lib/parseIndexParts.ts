/** Index key-part text parsing: the parts cell's free text —
 *  `col, col(10) DESC, (expr), (expr) DESC` — into the wire's part
 *  rows. The server re-parses and judges (the plan's conflict codes
 *  carry the human phrasing); this parser only routes the text onto
 *  the wire, and fails soft: an unparsable token yields null so the
 *  draft keeps its text and the plan explains the problem.
 */

import type { StructureIndexPartInput } from '@/api/structure'

/** Parse one parts text. Returns null when a token is not a part —
 *  the caller keeps the raw text and the server's plan reports the
 *  problem (the plan channel is the only judge). */
export function parseIndexParts(text: string): StructureIndexPartInput[] | null {
  const parts: StructureIndexPartInput[] = []
  for (const token of splitTopLevel(text)) {
    const part = parsePartToken(token)
    if (part === null) return null
    parts.push(part)
  }
  return parts
}

/** Compose part rows back into the parts text — the parse's inverse.
 *  The structured popover composes through this on every edit; the
 *  pair (parse ∘ compose) is an identity on the popover's own rows.
 *  A row with no column and no expression is not a part yet (the
 *  blank row waiting for input) — it contributes nothing. */
export function composeIndexPartsText(parts: readonly StructureIndexPartInput[]): string {
  return parts
    .filter((part) => (part.expression ?? '') !== '' || (part.column ?? '').trim() !== '')
    .map((part) => {
      const desc = part.desc ? ' DESC' : ''
      if (part.expression) return `(${part.expression})${desc}`
      const prefix = part.prefix && part.prefix > 0 ? `(${part.prefix})` : ''
      return `${part.column ?? ''}${prefix}${desc}`
    })
    .join(', ')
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
      if (ch === "'") {
        if (text[index + 1] === "'") {
          current += "'"
          index++
        } else {
          inQuote = false
        }
      }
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
  if (current.trim() !== '') tokens.push(current)
  return tokens.map((token) => token.trim()).filter((token) => token !== '')
}

/** Parse one token: `(expr)` wraps the inside verbatim (DESC may be
 *  appended); a bare identifier (letters/digits/underscore/dollar only
 *  — anything else must come quoted or parenthesized) takes an
 *  optional `(N)` prefix and DESC. A quoted identifier is taken as a
 *  column name with its quotes stripped. */
function parsePartToken(token: string): StructureIndexPartInput | null {
  let desc = false
  let body = token.trim()

  const descMatch = /\s+DESC$/i.exec(body)
  if (descMatch) {
    desc = true
    body = body.slice(0, descMatch.index).trim()
  }

  if (body.startsWith('(') && body.endsWith(')')) {
    const inner = body.slice(1, -1).trim()
    if (inner === '') return null
    return { expression: inner, desc }
  }

  const prefixMatch = /^([^(\s]+)\s*\(\s*(\d+)\s*\)$/.exec(body)
  let column = body
  let prefix: number | undefined
  if (prefixMatch) {
    column = prefixMatch[1]
    prefix = Number(prefixMatch[2])
  }

  // A backquoted identifier: strip the quotes (a name with special
  // characters goes over the wire unquoted — the server re-quotes).
  if (column.startsWith('`') && column.endsWith('`') && column.length >= 2) {
    column = column.slice(1, -1)
  } else if (!/^[A-Za-z0-9_$]+$/.test(column)) {
    return null
  }
  if (column === '') return null
  return { column, prefix, desc }
}
