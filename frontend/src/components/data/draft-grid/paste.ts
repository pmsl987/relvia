/** The shared paste walkthrough: parse the TSV block, plan the cell
 *  changes, hand them to the ledger. The hosts inject addressing,
 *  text columns, and value folding; row growth lives in resolveRow —
 *  it may return a fresh row's ref (the plane grows one row per
 *  overflow line) or null (the walk stops: the plane cannot grow). */

import type { CellChange, RowRef } from './channel'
import type { DraftChannel } from './channel'

export function parsePasteMatrix(text: string): string[][] | null {
  if (!text.includes('\n') && !text.includes('\t')) return null
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => line.split('\t'))
}

export interface PasteAnchor {
  row: number
  slot: number
}

export interface PasteIO<R extends RowRef> {
  /** Slot past this breaks the line's remaining cells. */
  columnCount: number
  resolveRow: (index: number) => R | null
  /** null = the column carries no text verb; the cell is skipped and
   *  the line's alignment holds. */
  textFieldAt: (slot: number) => string | null
  stage: (row: R, rowIndex: number, field: string, text: string) => unknown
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
  channel: DraftChannel,
  anchor: () => PasteAnchor,
): (event: ClipboardEvent) => { handled: boolean; staged: number } {
  return (event) => {
    const matrix = parsePasteMatrix(event.clipboardData?.getData('text') ?? '')
    if (!matrix) return { handled: false, staged: 0 }
    event.preventDefault()
    const changes = planPaste(matrix, anchor(), io())
    channel.record(changes, 'paste')
    return { handled: true, staged: changes.length }
  }
}
