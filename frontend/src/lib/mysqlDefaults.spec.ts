import { describe, expect, it } from 'vitest'
import { defaultCellText, defaultFromCellText } from './mysqlDefaults'

describe('defaultCellText', () => {
  it('each state paints its SQL text', () => {
    expect(defaultCellText(null)).toBeNull()
    expect(defaultCellText('')).toBe("''")
    expect(defaultCellText('0')).toBe('0')
    expect(defaultCellText("x'y")).toBe("x'y")
  })
})

describe('defaultFromCellText', () => {
  it('an empty text clears the default', () => {
    expect(defaultFromCellText('')).toBeNull()
    expect(defaultFromCellText('   ')).toBeNull()
  })

  it('the two-quote spelling is the empty string', () => {
    expect(defaultFromCellText("''")).toBe('')
    expect(defaultFromCellText(" '' ")).toBe('')
  })

  it('anything else is the literal itself', () => {
    expect(defaultFromCellText('0')).toBe('0')
    expect(defaultFromCellText('NULL')).toBe('NULL')
    expect(defaultFromCellText('CURRENT_TIMESTAMP')).toBe('CURRENT_TIMESTAMP')
    expect(defaultFromCellText("x'y")).toBe("x'y")
  })
})

describe('the Default cell round trip', () => {
  it('all three states return through their cell text', () => {
    for (const value of [null, '', '0', "x'y"] as (string | null)[]) {
      const text = defaultCellText(value)
      expect(defaultFromCellText(text ?? '')).toBe(value)
    }
  })
})
