import { describe, expect, it } from 'vitest'
import { toSqlLiteral } from './whereParser'

// The literal feeds the raw-WHERE channel (server-side splice, no
// parameterization) — escaping here is the only injection line of
// defense for the FK dialog's generated filter.
describe('toSqlLiteral', () => {
  it('emits integers and decimals bare', () => {
    expect(toSqlLiteral('42')).toBe('42')
    expect(toSqlLiteral('-3.14')).toBe('-3.14')
    expect(toSqlLiteral('0')).toBe('0')
  })

  it('quotes anything that is not strictly numeric', () => {
    expect(toSqlLiteral('12abc')).toBe("'12abc'")
    expect(toSqlLiteral('1e5')).toBe("'1e5'") // scientific notation: conservative
    expect(toSqlLiteral('')).toBe("''")
  })

  it('doubles embedded quotes', () => {
    expect(toSqlLiteral("O'Brien")).toBe("'O''Brien'")
  })

  it('doubles trailing backslashes — a lone one would eat the closing quote', () => {
    expect(toSqlLiteral('C:\\path\\')).toBe("'C:\\\\path\\\\'")
    expect(toSqlLiteral('a\\b')).toBe("'a\\\\b'")
  })
})
