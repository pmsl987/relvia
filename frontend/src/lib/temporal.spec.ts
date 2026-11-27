import { describe, expect, it } from 'vitest'
import { temporalHint } from './temporal'

describe('temporalHint', () => {
  it('names each temporal format, empty elsewhere', () => {
    expect(temporalHint('DATE')).toBe('YYYY-MM-DD')
    expect(temporalHint('datetime')).toBe('YYYY-MM-DD HH:MM:SS')
    expect(temporalHint('TIMESTAMP')).toBe('YYYY-MM-DD HH:MM:SS')
    expect(temporalHint('int')).toBe('')
  })
})
