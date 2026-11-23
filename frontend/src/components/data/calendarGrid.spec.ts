import { describe, expect, it } from 'vitest'
import { applyPanelDatePick, mergePanelTime, monthMatrix } from './calendarGrid'

describe('monthMatrix', () => {
  it('lays out Monday-first weeks with neighbor padding', () => {
    // November 2026 starts on a Sunday: the first row holds Mon Oct 26
    // through Sun Nov 1 — six leading out-of-month cells.
    const grid = monthMatrix(2026, 11)
    expect(grid).toHaveLength(6)
    expect(grid[0].map((cell) => cell.inMonth)).toEqual([
      false, false, false, false, false, false, true,
    ])
    expect(grid[0][6]).toEqual({ day: 1, inMonth: true })
  })

  it('covers a 31-day month spilling into a sixth row', () => {
    // January 2026: Thursday start (3 leading cells), 31 days — the
    // 31st lands on row five, row six is all February padding.
    const grid = monthMatrix(2026, 1)
    const inMonth = grid.flat().filter((cell) => cell.inMonth)
    expect(inMonth).toHaveLength(31)
    expect(inMonth.at(-1)?.day).toBe(31)
    expect(grid[5].every((cell) => !cell.inMonth)).toBe(true)
  })

  it('pads February 2026 with six leading cells (Sunday start)', () => {
    // February 2026 starts on a Sunday: Monday-first weeks pad six
    // out-of-month cells (rendered blank — their day numbers are
    // internal slots, not real neighbor dates).
    const grid = monthMatrix(2026, 2)
    expect(grid[0].slice(0, 6).every((cell) => !cell.inMonth)).toBe(true)
    expect(grid[0][6]).toEqual({ day: 1, inMonth: true })
  })
})

describe('applyPanelDatePick', () => {
  const NOW = new Date(2026, 10, 22, 14, 30, 5)

  it('a date column takes the picked date verbatim', () => {
    expect(applyPanelDatePick('2026-11-22', 'date', '2026-12-01', NOW)).toBe('2026-12-01')
  })

  it('a datetime draft keeps its valid time part', () => {
    expect(applyPanelDatePick('2026-11-22 09:15', 'datetime', '2026-12-01', NOW)).toBe(
      '2026-12-01 09:15:00',
    )
    expect(applyPanelDatePick('14:30', 'datetime', '2026-12-01', NOW)).toBe(
      '2026-12-01 14:30:00',
    )
  })

  it('a datetime draft without a time starts at midnight', () => {
    expect(applyPanelDatePick('', 'datetime', '2026-12-01', NOW)).toBe('2026-12-01 00:00:00')
    expect(applyPanelDatePick('garbage', 'datetime', '2026-12-01', NOW)).toBe(
      '2026-12-01 00:00:00',
    )
  })
})

describe('mergePanelTime', () => {
  const NOW = new Date(2026, 10, 22, 14, 30, 5)

  it('replaces the clock and pads, keeping the draft fraction when the row has none', () => {
    expect(mergePanelTime('2026-01-02 10:00:00.500', '9:5', NOW)).toBe('2026-01-02 09:05:00.500')
    expect(mergePanelTime('2026-01-02 10:00:00', '14:30:45.25', NOW)).toBe(
      '2026-01-02 14:30:45.25',
    )
  })

  it('a rejecting row text merges nothing', () => {
    expect(mergePanelTime('2026-01-02 10:00:00', '25:00', NOW)).toBeNull()
    expect(mergePanelTime('2026-01-02 10:00:00', '', NOW)).toBeNull()
  })

  it('a draft that does not parse rides today', () => {
    expect(mergePanelTime('garbage', '9:5', NOW)).toBe('2026-11-22 09:05:00')
  })

  it('the now keyword resolves to the clock time', () => {
    expect(mergePanelTime('2026-01-02 10:00:00', 'now', NOW)).toBe('2026-01-02 14:30:05')
  })
})
