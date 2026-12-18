import { describe, expect, it } from 'vitest'
import { cellDisplay, cellMarks, isNull, paintCellText } from './cellDisplay'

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

// The marks live at the render sites: cellDisplay itself stays raw —
// the copy text and the menu text read it.

describe('cellMarks', () => {
  it('a newline, a CRLF and a tab each paint as one mark', () => {
    expect(cellMarks('a\nb\r\nc\td')).toBe('a↵b↵c⇥d')
  })

  it('plain text passes through untouched', () => {
    expect(cellMarks('flat text')).toBe('flat text')
  })

  it('paintCellText maps painted indices onto source indices', () => {
    expect(paintCellText('a\r\nb')).toEqual({ text: 'a↵b', offsets: [0, 1, 3, 4] })
  })

  it('cellDisplay stays raw — the marks never enter the values', () => {
    expect(cellDisplay('a\nb\tc', 'empty')).toBe('a\nb\tc')
  })
})
