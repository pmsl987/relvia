import { describe, expect, it } from 'vitest'
import { charsetStageValue, collationCandidates } from './tableOptions'

describe('tableOptions charset pair rule', () => {
  it('a carried collation rides the gesture', () => {
    expect(charsetStageValue('utf8mb4', 'utf8mb4_bin')).toBe('utf8mb4:utf8mb4_bin')
    // binary's own collation is the charset name itself
    expect(charsetStageValue('binary', 'binary')).toBe('binary:binary')
  })

  it('a collation the new charset cannot carry gives way to the default', () => {
    expect(charsetStageValue('latin1', 'utf8mb4_0900_ai_ci')).toBe('latin1:latin1_swedish_ci')
    expect(charsetStageValue('utf8mb4', 'latin1_swedish_ci')).toBe('utf8mb4:utf8mb4_0900_ai_ci')
    expect(charsetStageValue('binary', 'utf8mb4_0900_ai_ci')).toBe('binary:binary')
    // an exotic charset falls back to the family guess — the server's
    // pair check refuses it with its own words if the guess is wrong
    expect(charsetStageValue('koi8r', 'utf8mb4_bin')).toBe('koi8r:koi8r_general_ci')
  })
})

describe('tableOptions collation candidates', () => {
  it('follows the charset, carried values first', () => {
    expect(collationCandidates('latin1', ['utf8mb4_0900_ai_ci', ''])).toEqual([
      'utf8mb4_0900_ai_ci',
      'latin1_general_ci',
      'latin1_bin',
    ])
  })

  it('utf8mb4 earns the 8.0 default beside the classic pair', () => {
    expect(collationCandidates('utf8mb4', [])).toEqual([
      'utf8mb4_0900_ai_ci',
      'utf8mb4_general_ci',
      'utf8mb4_bin',
    ])
  })

  it('binary offers its single collation and synthesizes nothing', () => {
    expect(collationCandidates('binary', ['utf8mb4_0900_ai_ci'])).toEqual([
      'utf8mb4_0900_ai_ci',
      'binary',
    ])
  })
})
