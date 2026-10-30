/**
 * WHERE-text lexer and BEST-EFFORT validator — a projection, not a
 * gate: anything it cannot parse still runs; the server is the only
 * arbiter of SQL validity. Three consumers: token coloring behind the
 * input (highlightSpans), completion suppression inside strings
 * (insideStringLiteral), and the unknown-column squiggle gate
 * (validateWhere — no error means we trust our ident judgments).
 *
 * Grammar (v1, deliberately narrow — unsupported syntax fails with a
 * position instead of guessing):
 *   expr    := andExpr (OR andExpr)*
 *   andExpr := notExpr (AND notExpr)*
 *   notExpr := NOT* isNullPredicate | primary
 *   primary := '(' expr ')' | predicate
 *   predicate := column
 *     | column (= | != | <> | > | >= | < | <=) literal
 *     | column LIKE literal
 *     | column (NOT)? IN '(' literal (',' literal)* ')'
 *     | column BETWEEN literal AND literal
 *     | column IS (NOT)? NULL
 *   literal := 'string' (″ escaped by doubling) | number | -number
 *   column  := identifier | `backtick identifier`
 */

export interface ParseFailure {
  message: string
  position: number
}

interface Token {
  kind: 'ident' | 'number' | 'string' | 'op' | 'lparen' | 'rparen' | 'comma'
  text: string
  /** Raw source text (identifiers keep backticks/quotes off). */
  value: string
  start: number
  end: number
}

const OPERATORS = ['>=', '<=', '!=', '<>', '=', '>', '<']

function tokenize(source: string): { tokens: Token[]; error: ParseFailure | null } {
  const tokens: Token[] = []
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (/\s/.test(char)) {
      index += 1
      continue
    }
    const start = index
    const quote = char.charCodeAt(0)
    // '…' and "…" are both string literals (MySQL default mode)
    if (quote === 39 || quote === 34) {
      index += 1
      let value = ''
      let closed = false
      while (index < source.length) {
        if (source.charCodeAt(index) === quote) {
          if (source.charCodeAt(index + 1) === quote) {
            value += char
            index += 2
            continue
          }
          closed = true
          index += 1
          break
        }
        value += source[index]
        index += 1
      }
      if (!closed) return { tokens, error: { message: 'unterminated string', position: start } }
      tokens.push({ kind: 'string', text: source.slice(start, index), value, start, end: index })
      continue
    }
    if (char.charCodeAt(0) === 96) {
      const close = source.indexOf(String.fromCharCode(96), index + 1)
      if (close < 0) return { tokens, error: { message: 'unterminated identifier', position: start } }
      const value = source.slice(index + 1, close)
      tokens.push({ kind: 'ident', text: source.slice(start, close + 1), value, start, end: close + 1 })
      index = close + 1
      continue
    }
    if (/[0-9]/.test(char) || (char === '-' && /[0-9]/.test(source[index + 1] ?? ''))) {
      const match = /^-?[0-9]+(\.[0-9]+)?/.exec(source.slice(index))
      if (!match) return { tokens, error: { message: 'bad number', position: start } }
      const text = match[0]
      tokens.push({ kind: 'number', text, value: text, start, end: index + text.length })
      index += text.length
      continue
    }
    if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index))!
      const text = match[0]
      tokens.push({ kind: 'ident', text, value: text, start, end: index + text.length })
      index += text.length
      continue
    }
    const operator = OPERATORS.find((candidate) => source.startsWith(candidate, index))
    if (operator) {
      tokens.push({ kind: 'op', text: operator, value: operator, start, end: index + operator.length })
      index += operator.length
      continue
    }
    if (char === '(') {
      tokens.push({ kind: 'lparen', text: '(', value: '(', start, end: index + 1 })
      index += 1
      continue
    }
    if (char === ')') {
      tokens.push({ kind: 'rparen', text: ')', value: ')', start, end: index + 1 })
      index += 1
      continue
    }
    if (char === ',') {
      tokens.push({ kind: 'comma', text: ',', value: ',', start, end: index + 1 })
      index += 1
      continue
    }
    return { tokens, error: { message: `unexpected character "${char}"`, position: index } }
  }
  return { tokens, error: null }
}

const keyword = (token: Token | undefined, word: string): boolean =>
  !!token && token.kind === 'ident' && token.value.toUpperCase() === word

/** Recursive-descent validator over the token stream — checks shape,
 *  builds nothing. */
class Validator {
  private index = 0

  constructor(
    private readonly tokens: Token[],
    private readonly source: string,
  ) {}

  validate(): ParseFailure | null {
    if (this.tokens.length === 0) return null
    const failure = this.expr()
    if (failure) return failure
    if (this.index < this.tokens.length) {
      return { message: 'unexpected trailing input', position: this.tokens[this.index].start }
    }
    return null
  }

  private peek(): Token | undefined {
    return this.tokens[this.index]
  }

  private eat(): Token {
    return this.tokens[this.index++]!
  }

  private fail(message: string, position?: number): ParseFailure {
    return { message, position: position ?? this.peek()?.start ?? this.source.length }
  }

  /** expr := andExpr (OR andExpr)* */
  private expr(): ParseFailure | null {
    let failure = this.andExpr()
    if (failure) return failure
    while (keyword(this.peek(), 'OR')) {
      this.eat()
      failure = this.andExpr()
      if (failure) return failure
    }
    return null
  }

  /** andExpr := notExpr (AND notExpr)* */
  private andExpr(): ParseFailure | null {
    let failure = this.notExpr()
    if (failure) return failure
    while (keyword(this.peek(), 'AND')) {
      this.eat()
      failure = this.notExpr()
      if (failure) return failure
    }
    return null
  }

  /** notExpr := NOT* isNullPredicate | primary — v1 narrows NOT to
   *  IS NULL negation only. */
  private notExpr(): ParseFailure | null {
    if (!keyword(this.peek(), 'NOT')) return this.primary()
    const start = this.eat().start
    while (keyword(this.peek(), 'NOT')) this.eat()
    const column = this.peek()
    if (!column || column.kind !== 'ident' || !keyword(this.tokens[this.index + 1], 'IS')) {
      return this.fail('NOT supports only IS NULL here', start)
    }
    return this.predicate()
  }

  private primary(): ParseFailure | null {
    const token = this.peek()
    if (!token) return this.fail('expression expected')
    if (token.kind === 'lparen') {
      this.eat()
      const inner = this.expr()
      if (inner) return inner
      const close = this.peek()
      if (!close || close.kind !== 'rparen') return this.fail('")" expected')
      this.eat()
      return null
    }
    return this.predicate()
  }

  private literal(): ParseFailure | null {
    const token = this.peek()
    if (!token) return this.fail('value expected')
    if (token.kind === 'string' || token.kind === 'number') {
      this.eat()
      return null
    }
    return this.fail('value expected')
  }

  private predicate(): ParseFailure | null {
    const column = this.peek()
    if (!column || column.kind !== 'ident') return this.fail('column expected')
    this.eat()
    const after = this.peek()

    // IS [NOT] NULL
    if (keyword(after, 'IS')) {
      this.eat()
      if (keyword(this.peek(), 'NOT')) this.eat()
      const nullToken = this.peek()
      if (!nullToken || !keyword(nullToken, 'NULL')) {
        return this.fail('NULL expected', nullToken?.start)
      }
      this.eat()
      return null
    }

    let negate = false
    if (keyword(after, 'NOT')) {
      this.eat()
      negate = true
    }

    if (keyword(this.peek(), 'LIKE')) {
      if (negate) return this.fail('NOT LIKE is not supported', after!.start)
      this.eat()
      return this.literal()
    }

    if (keyword(this.peek(), 'IN')) {
      this.eat()
      const open = this.peek()
      if (!open || open.kind !== 'lparen') return this.fail('"(" expected')
      this.eat()
      for (;;) {
        const failure = this.literal()
        if (failure) return failure
        if (this.peek()?.kind === 'comma') {
          this.eat()
          continue
        }
        break
      }
      const close = this.peek()
      if (!close || close.kind !== 'rparen') return this.fail('")" expected')
      this.eat()
      return null
    }

    if (keyword(this.peek(), 'BETWEEN')) {
      if (negate) return this.fail('NOT BETWEEN is not supported', after!.start)
      this.eat()
      const min = this.literal()
      if (min) return min
      if (!keyword(this.peek(), 'AND')) return this.fail('AND expected')
      this.eat()
      return this.literal()
    }

    if (negate) return this.fail('operator expected')

    const operator = this.peek()
    if (!operator || operator.kind !== 'op') return this.fail('operator expected')
    this.eat()
    return this.literal()
  }
}

/** Validate WHERE text against the supported grammar; null = parseable. */
export function validateWhere(text: string): ParseFailure | null {
  const { tokens, error } = tokenize(text)
  if (error) return error
  if (tokens.length === 0) return null
  return new Validator(tokens, text).validate()
}

/** SQL vocabulary of the grammar — the words that highlight as keywords. */
const KEYWORDS = new Set(['AND', 'OR', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'IS', 'NULL'])

export type HighlightKind = 'keyword' | 'string' | 'number' | 'ident' | 'op' | 'plain'

/** One consecutive text segment with its highlight class — spans cover
 *  the WHOLE text (whitespace included) so a backdrop layer can mirror
 *  the input glyph-for-glyph. */
export interface HighlightSpan {
  text: string
  kind: HighlightKind
}

/** Best-effort token coloring; untokenizable text passes through plain
 *  (same philosophy as the parser — never block, never guess). */
export function highlightSpans(text: string): HighlightSpan[] {
  const { tokens, error } = tokenize(text)
  if (error) return [{ text, kind: 'plain' }]
  const spans: HighlightSpan[] = []
  let cursor = 0
  for (const token of tokens) {
    if (token.start > cursor) spans.push({ text: text.slice(cursor, token.start), kind: 'plain' })
    const kind: HighlightKind =
      token.kind === 'ident' && KEYWORDS.has(token.value.toUpperCase())
        ? 'keyword'
        : token.kind === 'lparen' || token.kind === 'rparen' || token.kind === 'comma'
          ? 'op'
          : token.kind
    spans.push({ text: token.text, kind })
    cursor = token.end
  }
  if (cursor < text.length) spans.push({ text: text.slice(cursor), kind: 'plain' })
  return spans
}

/** True when text END sits inside an unterminated string literal —
 *  suppresses completion while typing inside strings. Handles both
 *  quote styles and the doubled-quote escape. */
export function insideStringLiteral(text: string): boolean {
  let quote = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (quote === 0) {
      if (code === 39 || code === 34) quote = code
    } else if (code === quote) {
      if (text.charCodeAt(index + 1) === quote) index += 1 // doubled escapes
      else quote = 0
    }
  }
  return quote !== 0
}

/** Format a value as a SQL literal (numbers bare, strings quoted). The
 *  result feeds the raw-WHERE channel, so escaping is the injection
 *  defense: quotes double, and backslashes double too — a trailing one
 *  would otherwise eat the closing quote under MySQL's default
 *  sql_mode. */
export function toSqlLiteral(value: string): string {
  const quote = String.fromCharCode(39)
  const numeric = /^-?[0-9]+(\.[0-9]+)?$/.test(value)
  if (numeric) return value
  const escaped = value.replace(/\\/g, '\\\\').split(quote).join(quote + quote)
  return quote + escaped + quote
}
