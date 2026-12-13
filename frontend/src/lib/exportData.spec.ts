import { describe, expect, it } from 'vitest'

import { toCsv, toJsonRecords } from './exportData'

// The export encoding rules are a shared contract with the Go-side
// export writer (spec-api "Export encoding"): these tests pin the
// frontend side.

describe('toCsv', () => {
  const columns = ['id', 'name']

  it('starts with a UTF-8 BOM, a header line, and CRLF endings', () => {
    const csv = toCsv(columns, [[1, 'alpha']])
    expect(csv.startsWith('\ufeffid,name\r\n')).toBe(true)
    expect(csv.endsWith('\r\n')).toBe(true)
  })

  it('escapes separators, quotes, and line breaks (RFC 4180)', () => {
    const csv = toCsv(columns, [[1, 'a,b'], [2, 'he said "hi"'], [3, 'line1\nline2']])
    expect(csv).toContain('1,"a,b"')
    expect(csv).toContain('2,"he said ""hi"""')
    expect(csv).toContain('3,"line1\nline2"')
  })

  it('keeps NULL and the empty string distinguishable', () => {
    const csv = toCsv(columns, [[1, null], [2, '']])
    expect(csv).toContain('1,\\N\r\n')
    expect(csv).toContain('2,\r\n')
  })

  it('neutralizes spreadsheet formula prefixes', () => {
    const csv = toCsv(columns, [[1, '=SUM(A1)'], [2, '@ref'], [3, '-abc'], [4, '+cmd']])
    expect(csv).toContain("1,'=SUM(A1)")
    expect(csv).toContain("2,'@ref")
    expect(csv).toContain("3,'-abc")
    expect(csv).toContain("4,'+cmd")
  })

  it('keeps numeric literals unquoted', () => {
    const csv = toCsv(columns, [[1, '-5'], [2, '+5'], [3, '-5e-3'], [4, '-.5']])
    expect(csv).toContain('1,-5')
    expect(csv).toContain('2,+5')
    expect(csv).toContain('3,-5e-3')
    expect(csv).toContain('4,-.5')
  })

  it('renders numbers and strings without extra decoration', () => {
    const csv = toCsv(columns, [[42, 'plain']])
    expect(csv).toContain('42,plain')
  })

  it('honors wizard options: delimiter, NULL word, no header, no BOM', () => {
    const csv = toCsv(columns, [[1, 'a,b'], [2, null]], {
      delimiter: ';',
      nullLiteral: 'NULL',
      header: false,
      bom: false,
    })
    // comma is ordinary under a semicolon delimiter
    expect(csv).toBe('1;a,b\r\n2;NULL\r\n')
  })

  it('EMPTY null literal writes an empty field', () => {
    const csv = toCsv(columns, [[1, null]], { nullLiteral: 'EMPTY', header: false, bom: false })
    expect(csv).toBe('1,\r\n')
  })

  it('formula guard off keeps raw text', () => {
    const csv = toCsv(columns, [[1, '=SUM(A1)']], { formulaGuard: false, header: false, bom: false })
    expect(csv).toBe('1,=SUM(A1)\r\n')
  })

  it('empty set without header or BOM writes nothing', () => {
    expect(toCsv(columns, [], { header: false, bom: false })).toBe('')
  })
})

describe('toJsonRecords', () => {
  it('keeps null and the empty string distinct', () => {
    const json = toJsonRecords(['a', 'b'], [[null, '']])
    expect(json).toBe('{"a":null,"b":""}\n')
  })

  it('preserves the column order and value types', () => {
    const json = toJsonRecords(['id', 'amount', 'qty'], [['9223372036854775807', '19.99', 5]])
    expect(json).toBe('{"id":"9223372036854775807","amount":"19.99","qty":5}\n')
  })

  it('renders an empty set as an empty stream', () => {
    expect(toJsonRecords(['a'], [])).toBe('')
  })

  it('separates records one per line', () => {
    const json = toJsonRecords(['a'], [[1], [2]])
    expect(json).toBe('{"a":1}\n{"a":2}\n')
  })

  it('indented layout is the record array, one field per line', () => {
    const json = toJsonRecords(['id', 'note'], [[1, null]], { indent: true })
    expect(json).toBe('[\n  {\n    "id": 1,\n    "note": null\n  }\n]\n')
  })

  it('escape non-ASCII rewrites string text to \\uXXXX', () => {
    const json = toJsonRecords(['名'], [['中文𝄞']], { escapeNonAscii: true })
    expect(json).toBe('{"\\u540d":"\\u4e2d\\u6587\\ud834\\udd1e"}\n')
  })
})
