/**
 * The date/time cell editor's parsing core (pure): turn lenient typed
 * text into the column's canonical serialization, or reject it. The
 * grid hosts decide WHICH columns get the editor — mysqlDateKind is
 * the MySQL table of that mapping; other dialects add their own table
 * and the parser stays dialect-free.
 *
 * Leniency rules: `-`, `/` and `.` are interchangeable date separators
 * (one kind per input); a two-part date is month-day in the current
 * year; a time may drop its seconds; `now`/`today` are keywords; a
 * datetime input may be time-only (rides today) or date-only (midnight).
 * Fractional seconds pass through untouched. Everything else — wrong
 * ranges, day counts that break leap years, mixed separators — rejects.
 */

export type DateInputKind = 'date' | 'datetime' | 'time'

export interface DateInputResult {
  /** The column's canonical serialization of the parsed input. */
  normalized: string
}

const DATE_SEPARATORS = ['-', '/', '.']
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function daysInMonth(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29
  return DAYS_IN_MONTH[month - 1]
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0')
}

function ymd(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Local-time YYYY-MM-DD of a date (the calendar panel's anchors). */
export function dateYmd(date: Date): string {
  return ymd(date)
}

function hms(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** `2026-11-22`, `11/22`, `2026.11.2` → `YYYY-MM-DD`, or null. A
 *  two-part input is month-day in `now`'s year; the year must be four
 *  digits (two-digit years are ambiguity we refuse). */
function parseDatePart(text: string, now: Date): string | null {
  const separator = DATE_SEPARATORS.find((candidate) => text.includes(candidate))
  if (separator === undefined) return null
  const parts = text.split(separator)
  if (parts.length !== 2 && parts.length !== 3) return null
  if (parts.some((part) => !/^\d{1,4}$/.test(part))) return null
  let year: number
  let month: number
  let day: number
  if (parts.length === 3) {
    if (parts[0].length !== 4) return null
    ;[year, month, day] = parts.map(Number) as [number, number, number]
  } else {
    year = now.getFullYear()
    ;[month, day] = parts.map(Number) as [number, number]
  }
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

/** `14:30`, `14:30:45`, `14:30:45.123` → `HH:MM:SS[.frac]`, or null. */
function parseTimePart(text: string): string | null {
  const match = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(\.\d+)?$/.exec(text)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = match[3] !== undefined ? Number(match[3]) : 0
  const fraction = match[4] ?? ''
  if (hours > 23 || minutes > 59 || seconds > 59) return null
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${fraction}`
}

/** Split a datetime input into its date and time texts. `T` counts as
 *  the separator only when a date precedes it. A time-only input
 *  returns a null date; a date-only input a null time. */
function splitDateAndTime(text: string): { dateText: string | null; timeText: string | null } | null {
  const tAt = text.search(/[tT]/)
  const byT = tAt > 0 ? [text.slice(0, tAt), text.slice(tAt + 1)] : null
  const bySpace = text.includes(' ') ? text.split(/\s+/) : null
  const pair = bySpace ?? byT
  if (pair) {
    if (pair.length !== 2 || pair[0] === '' || pair[1] === '') return null
    return { dateText: pair[0], timeText: pair[1] }
  }
  if (text.includes(':')) return { dateText: null, timeText: text }
  return { dateText: text, timeText: null }
}

/** Parse typed text against a column kind; null rejects the draft.
 *  A trailing zone designator (Z, +08:00) is dropped, not converted —
 *  DATETIME has no zone, the clock text is the value; converting would
 *  silently shift it eight hours under the user. */
export function parseDateInput(
  text: string,
  kind: DateInputKind,
  now: Date,
): DateInputResult | null {
  const input = text.trim().replace(/(z|[+-]\d{2}:?\d{2})$/i, '')
  if (input === '') return null
  const keyword = input.toLowerCase()
  if (keyword === 'now' || keyword === 'today') {
    if (kind === 'time') return keyword === 'now' ? { normalized: hms(now) } : null
    const time = keyword === 'now' ? hms(now) : '00:00:00'
    return { normalized: kind === 'date' ? ymd(now) : `${ymd(now)} ${time}` }
  }
  if (kind === 'time') {
    const time = parseTimePart(input)
    return time === null ? null : { normalized: time }
  }
  const split = splitDateAndTime(input)
  if (split === null) return null
  if (kind === 'date') {
    if (split.timeText !== null) return null
    const date = parseDatePart(split.dateText ?? '', now)
    return date === null ? null : { normalized: date }
  }
  if (split.dateText === null) {
    const time = parseTimePart(split.timeText ?? '')
    return time === null ? null : { normalized: `${ymd(now)} ${time}` }
  }
  const date = parseDatePart(split.dateText, now)
  if (date === null) return null
  const time = split.timeText === null ? '00:00:00' : parseTimePart(split.timeText)
  return time === null ? null : { normalized: `${date} ${time}` }
}

/** The MySQL table of column-type → editor kind. Precision suffixes
 *  (`datetime(6)`) and case are tolerated; fractional seconds keep
 *  their digits on commit (the parser never widens or narrows them). */
export function mysqlDateKind(type: string): DateInputKind | null {
  const base = type.trim().toLowerCase().replace(/\(.*\)/, '')
  if (base === 'date') return 'date'
  if (base === 'datetime' || base === 'timestamp') return 'datetime'
  if (base === 'time') return 'time'
  return null
}
