/**
 * The date cell-panel's pure calendar math: a month's grid and the
 * pick-merge rule. Monday-first weeks; a fixed six rows (the tail may
 * pad with the next month's opening days — they render muted and are
 * not clickable, so a stray click cannot pick a day the header does
 * not name).
 */

import { parseDateInput } from '@/lib/dateInput'

export interface CalendarDay {
  /** 1–31 */
  day: number
  /** False on the leading/trailing cells of neighboring months. */
  inMonth: boolean
}

/** Six Monday-first weeks covering `month`, plus neighbor padding.
 *  Out-of-month cells carry slot numbers (not real neighbor dates) —
 *  they render blank and never pick. */
export function monthMatrix(year: number, month: number): CalendarDay[][] {
  const firstOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7
  const daysInMonth = new Date(year, month, 0).getDate()
  const grid: CalendarDay[][] = []
  let day = -firstOffset + 1
  for (let week = 0; week < 6; week++) {
    const row: CalendarDay[] = []
    for (let slot = 0; slot < 7; slot++) {
      row.push({ day, inMonth: day >= 1 && day <= daysInMonth })
      day++
    }
    grid.push(row)
  }
  return grid
}

/** Merge a picked date into the draft: a datetime draft keeps its own
 *  valid time part (the calendar changed the date, not the clock); a
 *  draft without one starts at midnight. */
export function applyPanelDatePick(
  draft: string,
  kind: 'date' | 'datetime',
  dateText: string,
  now: Date,
): string {
  if (kind === 'date') return dateText
  const parsed = parseDateInput(draft, 'datetime', now)
  const time = parsed === null ? '00:00:00' : parsed.normalized.slice(11)
  return `${dateText} ${time}`
}
