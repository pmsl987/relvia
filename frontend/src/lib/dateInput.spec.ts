import { describe, expect, it } from 'vitest'
import { applyPanelDatePick, dateInputPrefixTolerable, mergePanelTime, mysqlDateKind, parseDateInput, type DateInputKind } from './dateInput'

// Fixed clock: 2026-11-22 14:30:05 local.
const NOW = new Date(2026, 10, 22, 14, 30, 5)

function parse(text: string, kind: DateInputKind): string | null {
  const result = parseDateInput(text, kind, NOW)
  return result === null ? null : result.normalized
}

describe('parseDateInput — date columns', () => {
  it('normalizes already-canonical and padded input', () => {
    expect(parse('2026-11-22', 'date')).toBe('2026-11-22')
    expect(parse('2026/11/2', 'date')).toBe('2026-11-02')
    expect(parse('2026.11.02', 'date')).toBe('2026-11-02')
  })

  it('defaults the year on a month-day input', () => {
    expect(parse('11/22', 'date')).toBe('2026-11-22')
    expect(parse('2.29', 'date')).toBeNull() // 2026 is not a leap year
    expect(parse('2/29', 'date')).toBeNull() // separator repeated for clarity
  })

  it('accepts leap-day on a leap year', () => {
    expect(parse('2024-02-29', 'date')).toBe('2024-02-29')
  })

  it('rejects out-of-range and malformed dates', () => {
    expect(parse('2026-13-01', 'date')).toBeNull()
    expect(parse('2026-00-10', 'date')).toBeNull()
    expect(parse('2026-11-31', 'date')).toBeNull()
    expect(parse('2026-11-00', 'date')).toBeNull()
    expect(parse('26-11-22', 'date')).toBeNull() // two-digit years are ambiguity
    expect(parse('2026-11-22 10:00', 'date')).toBeNull() // time does not fit
    expect(parse('', 'date')).toBeNull()
    expect(parse('   ', 'date')).toBeNull()
    // Year 0 rejects outright: MySQL strict mode takes no such date,
    // and the calendar library has no year 0 to render one with.
    expect(parse('0000-02-29', 'date')).toBeNull()
    expect(parse('0000-02-28', 'date')).toBeNull()
  })

  it('expands the keywords', () => {
    expect(parse('now', 'date')).toBe('2026-11-22')
    expect(parse('TODAY', 'date')).toBe('2026-11-22')
  })
})

describe('parseDateInput — datetime columns', () => {
  it('pads seconds and accepts T as the separator', () => {
    expect(parse('2026-11-22 14:30', 'datetime')).toBe('2026-11-22 14:30:00')
    expect(parse('2026-11-22T14:30', 'datetime')).toBe('2026-11-22 14:30:00')
    expect(parse('2026-11-22 9:5:3', 'datetime')).toBe('2026-11-22 09:05:03')
  })

  it('date-only rides midnight, time-only rides today', () => {
    expect(parse('2026-11-22', 'datetime')).toBe('2026-11-22 00:00:00')
    expect(parse('11/22', 'datetime')).toBe('2026-11-22 00:00:00')
    expect(parse('14:30', 'datetime')).toBe('2026-11-22 14:30:00')
  })

  it('keeps fractional seconds untouched', () => {
    expect(parse('2026-11-22 14:30:00.123', 'datetime')).toBe('2026-11-22 14:30:00.123')
    expect(parse('14:30:45.5', 'datetime')).toBe('2026-11-22 14:30:45.5')
  })

  it('expands the keywords', () => {
    expect(parse('now', 'datetime')).toBe('2026-11-22 14:30:05')
    expect(parse('today', 'datetime')).toBe('2026-11-22 00:00:00')
  })

  it('rejects impossible times', () => {
    expect(parse('2026-11-22 25:00', 'datetime')).toBeNull()
    expect(parse('2026-11-22 10:61', 'datetime')).toBeNull()
    expect(parse('2026-11-22 10:00:60', 'datetime')).toBeNull()
  })

  it('drops a trailing zone designator without converting the clock', () => {
    expect(parse('2026-11-22T14:30Z', 'datetime')).toBe('2026-11-22 14:30:00')
    expect(parse('2026-11-22 14:30:00+08:00', 'datetime')).toBe('2026-11-22 14:30:00')
  })
})

describe('parseDateInput — time columns', () => {
  it('pads to full seconds', () => {
    expect(parse('14:30', 'time')).toBe('14:30:00')
    expect(parse('9:5', 'time')).toBe('09:05:00')
    expect(parse('14:30:45', 'time')).toBe('14:30:45')
  })

  it('now is the clock, today is not a time', () => {
    expect(parse('now', 'time')).toBe('14:30:05')
    expect(parse('today', 'time')).toBeNull()
    expect(parse('2026-11-22 14:30', 'time')).toBeNull() // a date does not fit
  })

  it('rejects out-of-range values', () => {
    expect(parse('24:00', 'time')).toBeNull()
    expect(parse('12:60', 'time')).toBeNull()
    expect(parse('', 'time')).toBeNull()
  })
})

describe('mysqlDateKind', () => {
  it('maps the MySQL temporal types', () => {
    expect(mysqlDateKind('date')).toBe('date')
    expect(mysqlDateKind('datetime')).toBe('datetime')
    expect(mysqlDateKind('DATETIME(6)')).toBe('datetime')
    expect(mysqlDateKind('timestamp')).toBe('datetime')
    expect(mysqlDateKind('time')).toBe('time')
  })

  it('leaves every other type alone', () => {
    expect(mysqlDateKind('varchar(50)')).toBeNull()
    expect(mysqlDateKind('year')).toBeNull()
    expect(mysqlDateKind('enum')).toBeNull()
    expect(mysqlDateKind('int')).toBeNull()
  })
})

describe('dateInputPrefixTolerable — the red ring waits for typing', () => {
  function tolerable(text: string, kind: DateInputKind): boolean {
    return dateInputPrefixTolerable(text, kind, NOW)
  }

  it('an unfinished draft holds the ring off', () => {
    expect(tolerable('2026-', 'date')).toBe(true)
    expect(tolerable('2026-11-', 'date')).toBe(true)
    expect(tolerable('11/', 'date')).toBe(true)
    expect(tolerable('14:', 'time')).toBe(true)
    expect(tolerable('14:3', 'time')).toBe(true) // already parses as 14:03
    expect(tolerable('202', 'datetime')).toBe(true) // the year mid-typing
    expect(tolerable('2026', 'date')).toBe(true) // the year slot complete, in range
    expect(tolerable('2026', 'datetime')).toBe(true)
    expect(tolerable('2026-11-22+0', 'datetime')).toBe(true) // zone fragment mid-typing
    expect(tolerable('2026-11-22 14:30+08:', 'datetime')).toBe(true)
    expect(tolerable('2', 'datetime')).toBe(true)
    expect(tolerable('n', 'date')).toBe(true) // `now` in progress
    expect(tolerable('toda', 'date')).toBe(true)
  })

  it('a complete slot out of range turns the ring on', () => {
    expect(tolerable('25:', 'time')).toBe(false)
    expect(tolerable('12:70', 'time')).toBe(false)
    expect(tolerable('2026-13', 'date')).toBe(false)
    expect(tolerable('2026-13-0', 'date')).toBe(false)
    expect(tolerable('2026-02-30', 'date')).toBe(false) // the month has no room
    expect(tolerable('2026-13-01+0', 'date')).toBe(false) // a zone fragment never masks the prefix
    expect(tolerable('20261', 'date')).toBe(false) // past the year's width
    expect(tolerable('25', 'time')).toBe(false)
  })

  it('text no slot accepts turns the ring on', () => {
    expect(tolerable('abc', 'date')).toBe(false)
    expect(tolerable('2026-x', 'date')).toBe(false)
    expect(tolerable('2026-11-22q', 'date')).toBe(false)
  })

  it('a datetime draft tolerates each half independently', () => {
    expect(tolerable('2026-11-22 1', 'datetime')).toBe(true)
    expect(tolerable('2026-11-22 14:3', 'datetime')).toBe(true)
    expect(tolerable('2026-11-22 25:', 'datetime')).toBe(false)
    expect(tolerable('2026-13-01 10:', 'datetime')).toBe(false)
  })
})

describe('mergePanelTime', () => {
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

describe('applyPanelDatePick', () => {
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
