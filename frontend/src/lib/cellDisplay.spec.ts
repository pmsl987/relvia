import { describe, expect, it } from 'vitest'
import { cellDisplay, isNull } from './cellDisplay'

describe('cellDisplay', () => {
  it('an untouched cell (undefined) renders empty — never the NULL marker', () => {
    expect(cellDisplay(undefined, 'plain')).toBe('')
    expect(cellDisplay(undefined, 'italic-gray')).toBe('')
    expect(cellDisplay(undefined, 'empty')).toBe('')
  })

  it('an explicit null follows the user NULL style', () => {
    expect(cellDisplay(null, 'plain')).toBe('NULL')
    expect(cellDisplay(null, 'italic-gray')).toBe('NULL')
    expect(cellDisplay(null, 'empty')).toBe('')
  })

  it('an empty string is empty; values render as strings', () => {
    expect(cellDisplay('', 'plain')).toBe('')
    expect(cellDisplay(11, 'plain')).toBe('11')
  })
})

describe('isNull', () => {
  it('only an explicit null is the NULL marker', () => {
    expect(isNull(null)).toBe(true)
    expect(isNull(undefined)).toBe(false)
    expect(isNull('')).toBe(false)
  })
})
