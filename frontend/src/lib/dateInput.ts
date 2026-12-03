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
 * datetime input may be time-only (today's date fills in) or
 * date-only (the time is midnight). Fractional seconds pass through
 * untouched. Everything else — wrong ranges, day counts that break
 * leap years, mixed separators — rejects.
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

/** True while typed text can still grow into a parseable input — the
 *  validity ring holds off during typing (`2026-` is not wrong yet);
 *  false once a complete slot already sits out of range (`25:`, `13`
 *  in the month slot, a day the month has no room for) or the text
 *  cannot continue at all (`abc`). */
export function dateInputPrefixTolerable(
  text: string,
  kind: DateInputKind,
  now: Date,
): boolean {
  const input = text.trim().replace(/(z|[+-]\d{2}:?\d{2})$/i, '')
  if (input === '') return true
  const keyword = input.toLowerCase()
  if ('now'.startsWith(keyword) || 'today'.startsWith(keyword)) return true
  if (parseDateInput(input, kind, now) !== null) return true
  // A trailing zone fragment (`+0`, `+08:`) can only complete into the
  // designator the commit gate drops — the prefix alone is the verdict.
  const zoneFragment = /^(.+)([+-]\d{0,2}:?\d{0,2})$/.exec(input)
  if (zoneFragment !== null && parseDateInput(zoneFragment[1], kind, now) !== null) return true
  // Bare digits: the first slot mid-typing — the year (up to its
  // four-digit width) or the hour (a second digit may still fall
  // inside 0-23).
  if (/^\d+$/.test(input)) {
    return kind === 'time' ? input.length === 1 || Number(input) <= 23 : input.length <= 4
  }
  if (/[^\d\s./:tT-]/i.test(input)) return false // a character no slot accepts
  return halvesTolerable(input, now)
}

/** Walk the draft's segments in the parser's slot order: every
 *  complete slot must sit in range; a partial last slot (or an open
 *  trailing separator) only needs room to grow. */
function halvesTolerable(input: string, now: Date): boolean {
  const endsOpen = /[-/.: tT]$/.test(input)
  const halves = input.split(/[ tT]/).filter((part) => part !== '')
  if (halves.length === 0) return true
  if (halves.length > 2) return false
  if (halves.length === 1) {
    const only = halves[0]
    return only.includes(':')
      ? timeHalfTolerable(only.split(':').filter((s) => s !== ''))
      : dateHalfTolerable(only.split(/[-/.]/).filter((s) => s !== ''), endsOpen, true, now)
  }
  const [dateHalf, timeHalf] = halves
  if (dateHalf.includes(':')) return false // time text before the date
  return (
    dateHalfTolerable(dateHalf.split(/[-/.]/).filter((s) => s !== ''), false, false, now) &&
    timeHalfTolerable(timeHalf.split(':').filter((s) => s !== ''))
  )
}

function timeHalfTolerable(segments: string[]): boolean {
  if (segments.length === 0) return true
  if (segments.length > 3) return false
  const ceilings = [23, 59, 59]
  for (let i = 0; i < segments.length; i++) {
    const value = Number(segments[i])
    if (value > ceilings[i]) return false
  }
  return true
}

function dateHalfTolerable(
  segments: string[],
  endsOpen: boolean,
  singleAllowed: boolean,
  now: Date,
): boolean {
  if (segments.length === 0) return true
  if (segments.length > 3) return false
  // A lone segment only continues legally while its separator is
  // still expected (`2026-`); closed, it is a shape that never parses.
  if (segments.length === 1) return singleAllowed && endsOpen
  // A leading 4-digit run is the year slot (the parser's rule); a
  // closed three-segment shape with a shorter leading run never parses.
  const yearFirst = segments.length === 3 || segments[0].length === 4
  if (segments.length === 3 && segments[0].length !== 4) return false
  const year = yearFirst ? Number(segments[0]) : now.getFullYear()
  const monthAt = yearFirst ? 1 : 0
  for (let i = 0; i < segments.length; i++) {
    const isLast = i === segments.length - 1
    const width = yearFirst && i === 0 ? 4 : 2
    const complete = !isLast || endsOpen || segments[i].length >= width
    const value = Number(segments[i])
    let ceiling: number
    if (yearFirst && i === 0) ceiling = 9999
    else if (i === monthAt) ceiling = 12
    else ceiling = daysInMonth(year, Number(segments[monthAt]))
    if (value > ceiling || (complete && value < 1)) return false
  }
  return true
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
