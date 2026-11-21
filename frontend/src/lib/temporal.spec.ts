import { describe, expect, it } from 'vitest'
import { temporalDefault, temporalHint } from './temporal'

const noon = new Date(2026, 10, 21, 12, 34, 56) // local time — Nov 21 2026

describe('temporalDefault', () => {
  it('DATE gets the local day', () => {
    expect(temporalDefault('date', noon)).toBe('2026-11-21')
  })

  it('DATETIME and TIMESTAMP get the local second', () => {
    expect(temporalDefault('datetime', noon)).toBe('2026-11-21 12:34:56')
    expect(temporalDefault('timestamp', noon)).toBe('2026-11-21 12:34:56')
  })

  it('everything else stays untouched', () => {
    expect(temporalDefault('time', noon)).toBeNull()
    expect(temporalDefault('year', noon)).toBeNull()
    expect(temporalDefault('varchar(50)', noon)).toBeNull()
  })

  it('pads single-digit fields', () => {
    const early = new Date(2026, 0, 5, 1, 2, 3)
    expect(temporalDefault('datetime', early)).toBe('2026-01-05 01:02:03')
  })
})

describe('temporalHint', () => {
  it('names each temporal format, empty elsewhere', () => {
    expect(temporalHint('DATE')).toBe('YYYY-MM-DD')
    expect(temporalHint('datetime')).toBe('YYYY-MM-DD HH:MM:SS')
    expect(temporalHint('TIMESTAMP')).toBe('YYYY-MM-DD HH:MM:SS')
    expect(temporalHint('int')).toBe('')
  })
})
