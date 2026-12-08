import { describe, expect, it } from 'vitest'
import { parsePasteMatrix, planPaste, spreadsheetField, type PasteIO } from './paste'
import type { IdentityRowRef } from './refs'

describe('parsePasteMatrix', () => {
  it('splits on tabs and newlines and trims trailing empty lines', () => {
    expect(parsePasteMatrix('a\tb\r\n1\t2\r\n\r\n')).toEqual([['a', 'b'], ['1', '2']])
  })

  it('returns null for a single value — the input keeps its native paste', () => {
    expect(parsePasteMatrix('plain')).toBeNull()
  })

  it('parses a quoted single field — the wrapper is syntax, not content', () => {
    expect(parsePasteMatrix('"say ""hi"""')).toEqual([['say "hi"']])
    expect(parsePasteMatrix('"a b"')).toEqual([['a b']])
  })

  it('an unterminated quoted text keeps the raw path', () => {
    expect(parsePasteMatrix('"abc')).toBeNull()
    expect(parsePasteMatrix('"')).toBeNull()
  })

  it('unquotes a quoted cell carrying tabs and newlines, doubled quotes standing for one', () => {
    expect(parsePasteMatrix('"a\tb"\t"c\n"')).toEqual([['a\tb', 'c\n']])
    expect(parsePasteMatrix('"say ""hi"""\t2')).toEqual([['say "hi"', '2']])
  })

  it('keeps a mid-field quote literal and trims trailing empty lines', () => {
    expect(parsePasteMatrix('a"b\tc\r\n\r\n')).toEqual([['a"b', 'c']])
  })
})

describe('spreadsheetField', () => {
  it('quotes a field carrying a separator or a quote; the parser reads it back whole', () => {
    for (const raw of ['a\tb', 'c\nd', 'e\rf', 'say "hi"']) {
      expect(parsePasteMatrix(spreadsheetField(raw))).toEqual([[raw]])
    }
    expect(spreadsheetField('plain')).toBe('plain')
  })
})

describe('planPaste', () => {
  const io: PasteIO<IdentityRowRef<number>> = {
    columnCount: 3,
    // rows 0-1 exist; beyond grows one row per overflow line
    resolveRow: (index) => ({ kind: 'identity', rowId: index }),
    // slot 1 carries no text verb
    textFieldAt: (slot) => (slot === 1 ? null : `f${slot}`),
    stage: (row, rowIndex, field, text) => `${row.rowId}:${rowIndex}:${field}:${text}`,
  }

  it('walks past the end through resolveRow and keeps alignment over non-text columns', () => {
    const changes = planPaste([['a', 'b', 'c'], ['d', 'e', 'f']], { row: 1, slot: 0 }, io)
    expect(changes.map((change) => change.after)).toEqual([
      '1:1:f0:a',
      '1:1:f2:c',
      '2:2:f0:d',
      '2:2:f2:f',
    ])
  })

  it('stops the walk at resolveRow null (a plane that cannot grow)', () => {
    const frozen: PasteIO<IdentityRowRef<number>> = {
      ...io,
      resolveRow: (index) => (index < 2 ? { kind: 'identity', rowId: index } : null),
    }
    expect(planPaste([['a'], ['b'], ['c']], { row: 1, slot: 0 }, frozen)).toHaveLength(1)
  })
})
