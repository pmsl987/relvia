/**
 * SQL text scanning: the quote-and-paren state machine under the
 * structure editors' text comparisons and free-text parsers. The
 * server normalizes quoted SQL text and splits comma lists the same
 * way — the client mirrors must not drift apart.
 */

/** Lowercase with whitespace dropped outside single-quoted values:
 *  'VARCHAR ( 20 )' equals 'varchar(20)'; enum('a b') and enum('ab')
 *  stay different — dropping an inner space would silently discard
 *  the edit. Doubled quotes fold as one pair. The same normalization
 *  the server's plan applies. */
export function foldSqlText(text: string): string {
  const lowered = text.toLowerCase()
  let folded = ''
  let inQuote = false
  for (let index = 0; index < lowered.length; index++) {
    const ch = lowered[index]
    if (inQuote) {
      folded += ch
      if (ch === "'") {
        if (lowered[index + 1] === "'") {
          folded += "'"
          index++
        } else {
          inQuote = false
        }
      }
      continue
    }
    if (ch === "'") {
      inQuote = true
      folded += ch
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue
    folded += ch
  }
  return folded
}

/** Split on commas outside parentheses and single-quoted strings,
 *  trimming each token. Empty tokens stay in the list — the caller
 *  decides whether one is a shape failure (a reference column list's
 *  `(,id)`) or skippable (an index parts list's blanks). Doubled
 *  quotes stay inside their quoted span. */
export function splitSqlTopLevel(text: string): string[] {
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
  tokens.push(current)
  return tokens.map((token) => token.trim())
}
