import { describe, expect, it } from 'vitest'
import { locateComboOption, moveComboHighlight } from './comboBoxList'

const OPTIONS = ['int', 'bigint', 'varchar(50)', 'varchar(255)', 'text']

describe('locateComboOption', () => {
  it('a full value locates its own entry, case-insensitively', () => {
    expect(locateComboOption(OPTIONS, 'varchar(255)')).toBe(3)
    expect(locateComboOption(OPTIONS, 'INT')).toBe(0)
  })

  it('a partial value locates the first entry it prefixes', () => {
    expect(locateComboOption(OPTIONS, 'var')).toBe(2)
    expect(locateComboOption(OPTIONS, 'b')).toBe(1)
  })

  it('an empty or unmatched draft locates nothing (the free text stands)', () => {
    expect(locateComboOption(OPTIONS, '')).toBe(-1)
    expect(locateComboOption(OPTIONS, 'zzz')).toBe(-1)
    expect(locateComboOption(OPTIONS, '(50)')).toBe(-1)
  })
})

describe('moveComboHighlight', () => {
  it('steps and wraps at both ends', () => {
    expect(moveComboHighlight(3, 0, 1)).toBe(1)
    expect(moveComboHighlight(3, 2, 1)).toBe(0)
    expect(moveComboHighlight(3, 0, -1)).toBe(2)
    expect(moveComboHighlight(3, 1, -1)).toBe(0)
  })

  it('nothing highlighted steps to the head or the tail', () => {
    expect(moveComboHighlight(3, -1, 1)).toBe(0)
    expect(moveComboHighlight(3, -1, -1)).toBe(2)
  })

  it('an empty list stays at -1', () => {
    expect(moveComboHighlight(0, -1, 1)).toBe(-1)
  })
})
