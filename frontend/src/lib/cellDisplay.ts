import type { BinaryValue } from '@/api/query'
import type { NullStyle } from '@/stores/settings'

/** The grid's NULL/absence display contract: an explicit null follows
 *  the user's NULL style; an undefined cell is untouched (the insert
 *  grid's unstaged cell) — it renders empty, never as the NULL
 *  marker. */

/** An explicit NULL; absence (undefined) is not one. */
export function isNull(value: unknown): boolean {
  return value === null
}

export function cellDisplay(value: unknown, nullStyle: NullStyle): string {
  if (value === undefined) return ''
  if (value === null) return nullStyle === 'empty' ? '' : 'NULL'
  if (value === '') return ''
  return String(value)
}

/** The glyphs a newline and a tab paint as in the grid — one mark per
 *  line break (\r\n paints as a single ↵). Data carrying the literal
 *  glyphs reads ambiguously on screen only: marks live at the render
 *  sites, never in the stored value, the copy text, or the edit
 *  draft. */
export const NEWLINE_MARK = '↵' // U+21B5
export const TAB_MARK = '⇥' // U+21E5

/** The painted form plus the map painted index → source index (one
 *  entry past the end). A mark can stand for two source characters,
 *  so painted indices never double as source indices — the editor's
 *  readback needs the map to splice DOM changes back into the draft. */
export function paintCellText(text: string): { text: string; offsets: number[] } {
  let out = ''
  const offsets: number[] = []
  let i = 0
  while (i < text.length) {
    const size = text[i] === '\r' && text[i + 1] === '\n' ? 2 : 1
    offsets.push(i)
    out +=
      text[i] === '\n' || text[i] === '\r'
        ? NEWLINE_MARK
        : text[i] === '\t'
          ? TAB_MARK
          : text[i]
    i += size
  }
  offsets.push(text.length)
  return { text: out, offsets }
}

/** The cell's display marks: newline and tab become visible glyphs so
 *  a multi-line value never reads as a flat one. Render sites only.
 *  Unmarked text — the overwhelming case — returns untouched, without
 *  building the readback's index map. */
export function cellMarks(text: string): string {
  return /[\r\n\t]/.test(text) ? paintCellText(text).text : text
}

/** Whether a value is a binary cell marker (the wire's length marker,
 *  never the bytes). */
export function isBinaryValue(value: unknown): value is BinaryValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { binary?: unknown }).binary === 'number'
  )
}

/** The read-only placeholder a binary cell renders — and copies — as. */
export function binaryLabel(value: BinaryValue): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value.binary
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  const rounded = unit === 0 || size >= 10 ? Math.round(size) : Math.round(size * 10) / 10
  return `(binary ${rounded} ${units[unit]})`
}
