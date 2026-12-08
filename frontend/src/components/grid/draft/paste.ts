/** The shared paste entry: parse the TSV block, plan the cell changes,
 *  hand them to the host's write calls. The host injects addressing,
 *  text columns, and value merging; row growth lives in resolveRow —
 *  it may return a fresh row's ref (the grid grows one row per
 *  overflow line) or null (the walk stops: the grid cannot grow).
 *  The frame grammar's write half lives here too: spreadsheetField
 *  quotes a field by exactly the rule parsePasteMatrix reads. */

import type { CellChange, RowRef } from './refs'

/** The spreadsheet clipboards wrap a cell in quotes when it carries a
 *  tab, a newline or a double quote; the quoted body takes any
 *  characters and a doubled quote stands for one. A quote opens a
 *  field only at its start — a mid-field quote is literal. */
export function parsePasteMatrix(text: string): string[][] | null {
  // A separatorless single field stays raw (the input keeps its native
  // paste) — except the spreadsheet clipboards' own quoting: a value
  // carrying quotes travels as "say ""hi""" with no separators, and
  // the wrapper is syntax, not content. Unterminated text keeps the
  // raw path.
  if (
    !text.includes('\n') &&
    !text.includes('\t') &&
    !(text.length >= 2 && text.startsWith('"') && text.endsWith('"'))
  ) {
    return null
  }
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"' && cell === '') {
      quoted = true
    } else if (ch === '\t') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  row.push(cell)
  rows.push(row)
  while (
    rows.length > 0 &&
    rows[rows.length - 1].length === 1 &&
    rows[rows.length - 1][0] === ''
  ) {
    rows.pop()
  }
  return rows
}

/** The write half of the same rule: a field carrying a tab, a newline
 *  or a double quote travels wrapped in quotes, its own quotes
 *  doubled; anything else travels raw. */
export function spreadsheetField(text: string): string {
  return /[\t\r\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export interface PasteAnchor {
  row: number
  slot: number
}

/** The anchor every grid host repeats: the focused cell, else the
 *  picked column's top, else the grid's top-left. `slotOf` maps the
 *  anchor's raw column to the display slot (identity where no display
 *  reordering exists). */
export function focusedAnchor(
  grid:
    | {
        focusedCell?: { row: number; column: number } | null
        selectedColumn?: number | null
      }
    | null
    | undefined,
  slotOf: (column: number) => number = (column) => column,
): PasteAnchor {
  const focus = grid?.focusedCell ?? null
  const anchorColumn = focus?.column ?? grid?.selectedColumn ?? 0
  return {
    row: focus?.row ?? 0,
    slot: Math.max(0, slotOf(anchorColumn)),
  }
}

export interface PasteIO<R extends RowRef> {
  /** Slot past this breaks the line's remaining cells. */
  columnCount: number
  resolveRow: (index: number) => R | null
  /** null = the column carries no text verb; the cell is skipped and
   *  the line's alignment holds. */
  textFieldAt: (slot: number) => string | null
  stage: (row: R, rowIndex: number, field: string, text: string) => unknown
  /** The one write entry for grids whose per-cell write is a batch
   *  primitive: stage only collects, apply commits the whole walk in
   *  one call. Absent: stage writes each cell itself. */
  apply?: (changes: CellChange<R>[]) => void
}

export function planPaste<R extends RowRef>(
  matrix: string[][],
  anchor: PasteAnchor,
  io: PasteIO<R>,
): CellChange<R>[] {
  const changes: CellChange<R>[] = []
  for (const [rowOffset, line] of matrix.entries()) {
    const rowIndex = anchor.row + rowOffset
    const row = io.resolveRow(rowIndex)
    if (!row) break
    for (let field = 0; field < line.length; field++) {
      const slot = anchor.slot + field
      if (slot >= io.columnCount) break
      const fieldIdentity = io.textFieldAt(slot)
      if (fieldIdentity === null) continue
      changes.push({
        row,
        field: fieldIdentity,
        after: io.stage(row, rowIndex, fieldIdentity, line[field]),
      })
    }
  }
  return changes
}

export function useDraftPaste<R extends RowRef>(
  io: () => PasteIO<R>,
  anchor: () => PasteAnchor,
): (event: ClipboardEvent) => { handled: boolean; staged: number } {
  return (event) => {
    const matrix = parsePasteMatrix(event.clipboardData?.getData('text') ?? '')
    if (!matrix) return { handled: false, staged: 0 }
    event.preventDefault()
    return { handled: true, staged: pasteMatrix(matrix, anchor(), io()) }
  }
}

/** One matrix against one anchor — the paste walk the keyboard entry
 *  and the cell menu's paste verb share. Returns the staged count. */
export function pasteMatrix<R extends RowRef>(
  matrix: string[][],
  anchor: PasteAnchor,
  io: PasteIO<R>,
): number {
  const changes = planPaste(matrix, anchor, io)
  io.apply?.(changes)
  return changes.length
}
