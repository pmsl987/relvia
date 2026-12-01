import { describe, expect, it } from 'vitest'
import { splitStatements, statementAt } from './statementSplitter'

// Wrong splits send the wrong statement to the server — every case
// here is a way that naive `split(';')` breaks.
describe('splitStatements', () => {
  it('splits on statement-terminating semicolons only', () => {
    const spans = splitStatements('SELECT 1; SELECT 2;')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1', 'SELECT 2'])
  })

  it('keeps the unterminated last statement', () => {
    const spans = splitStatements('SELECT 1; SELECT 2')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1', 'SELECT 2'])
  })

  it('ignores semicolons inside string literals and their escapes', () => {
    const spans = splitStatements("SELECT 'a;b', 'it''s;', 'x\\\\;'; SELECT 2")
    expect(spans.map((span) => span.text)).toEqual([
      "SELECT 'a;b', 'it''s;', 'x\\\\;'",
      'SELECT 2',
    ])
  })

  it('ignores semicolons in quoted identifiers', () => {
    const spans = splitStatements('SELECT `a;b` FROM t; SELECT 2')
    expect(spans).toHaveLength(2)
  })

  it('ignores semicolons in line and block comments', () => {
    const spans = splitStatements('SELECT 1 -- ; not a terminator\n; SELECT 2 /* ; */; SELECT 3')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1 -- ; not a terminator', 'SELECT 2 /* ; */', 'SELECT 3'])
  })

  it('does not treat a double dash without trailing whitespace as a comment', () => {
    const spans = splitStatements('SELECT 1--2; SELECT 2')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1--2', 'SELECT 2'])
  })

  it('keeps a trailing double dash a comment at end of input', () => {
    const spans = splitStatements('SELECT 1 --')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1 --'])
  })

  it('drops whitespace-only spans', () => {
    const spans = splitStatements('  ;  ; SELECT 1  ')
    expect(spans.map((span) => span.text)).toEqual(['SELECT 1'])
  })
})

describe('statementAt', () => {
  const script = 'SELECT 1; SELECT 2'

  it('locates the statement under the cursor', () => {
    expect(statementAt(script, 4)).toBe('SELECT 1')
    expect(statementAt(script, 14)).toBe('SELECT 2')
  })

  it('returns null in the gap between statements', () => {
    expect(statementAt(script, 9)).toBeNull()
  })

  it('treats a cursor just before a terminator as inside', () => {
    expect(statementAt(script, 8)).toBe('SELECT 1')
  })
})
