import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EMPTY_STRING_WORD,
  DEFAULT_NULL_WORD,
  defaultCellValue,
  defaultFromCellText,
  defaultOptionsForType,
} from './mysqlDefaults'

describe('defaultFromCellText', () => {
  it('empty text and the NULL word stage null', () => {
    expect(defaultFromCellText('')).toBeNull()
    expect(defaultFromCellText('NULL')).toBeNull()
    expect(defaultFromCellText('  NULL  ')).toBeNull()
  })

  it('the EMPTY STRING word stages the empty string', () => {
    expect(defaultFromCellText('EMPTY STRING')).toBe('')
    expect(defaultFromCellText(' EMPTY STRING ')).toBe('')
  })

  it('anything else is the literal itself', () => {
    expect(defaultFromCellText('0')).toBe('0')
    expect(defaultFromCellText('CURRENT_TIMESTAMP')).toBe('CURRENT_TIMESTAMP')
    expect(defaultFromCellText('two words')).toBe('two words')
  })
})

describe('defaultCellValue', () => {
  it('null paints the marker on a nullable row and blank on a NOT NULL one', () => {
    expect(defaultCellValue(null, true)).toBeNull()
    expect(defaultCellValue(null, false)).toBe('')
  })

  it('the empty string paints its constant, whatever the nullability', () => {
    expect(defaultCellValue('', true)).toBe(DEFAULT_EMPTY_STRING_WORD)
    expect(defaultCellValue('', false)).toBe(DEFAULT_EMPTY_STRING_WORD)
  })

  it('a value paints as itself', () => {
    expect(defaultCellValue('0', true)).toBe('0')
  })
})

describe('defaultOptionsForType', () => {
  it('the NULL word rides a nullable row only — a NOT NULL column cannot default to NULL', () => {
    expect(defaultOptionsForType('', true)).toEqual([DEFAULT_NULL_WORD])
    expect(defaultOptionsForType('', false)).toEqual([])
    // a TEXT family carries no literal default at all
    expect(defaultOptionsForType('text', true)).toEqual([DEFAULT_NULL_WORD])
  })

  it('string-literal families offer the empty string', () => {
    expect(defaultOptionsForType('varchar', true)).toEqual([
      DEFAULT_NULL_WORD,
      DEFAULT_EMPTY_STRING_WORD,
    ])
    expect(defaultOptionsForType("enum('a','b')", false)).toEqual([DEFAULT_EMPTY_STRING_WORD])
  })

  it('temporal families offer CURRENT_TIMESTAMP', () => {
    expect(defaultOptionsForType('timestamp', true)).toEqual([DEFAULT_NULL_WORD, 'CURRENT_TIMESTAMP'])
    expect(defaultOptionsForType('datetime(6)', false)).toEqual(['CURRENT_TIMESTAMP'])
  })

  it('numeric families offer zero', () => {
    expect(defaultOptionsForType('int', true)).toEqual([DEFAULT_NULL_WORD, '0'])
    expect(defaultOptionsForType('int unsigned', false)).toEqual(['0'])
    expect(defaultOptionsForType('decimal(10,0)', true)).toEqual([DEFAULT_NULL_WORD, '0'])
  })
})

describe('the Default cell round trip', () => {
  it('a staged default returns through its cell text', () => {
    for (const value of [null, '', '0', "x'y"] as (string | null)[]) {
      const cell = defaultCellValue(value, true)
      const text = cell === null ? '' : cell
      expect(defaultFromCellText(text)).toBe(value)
    }
  })
})
