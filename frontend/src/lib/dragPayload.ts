/**
 * The drag-and-drop payload protocol between the schema tree (the
 * producer) and the ER canvas (the consumer) — one owner for the MIME
 * types, the payload shapes, and their encode/decode. The decode is
 * typed and total: a payload that fails to parse or misses a field
 * reads as no-drop, never as a corrupted drop.
 */

export interface TableDragPayload {
  connectionId: string
  schema: string
  table: string
}

export interface ColumnDragPayload extends TableDragPayload {
  column: string
}

export const TABLE_DRAG_MIME = 'application/x-relvia-table'
export const COLUMN_DRAG_MIME = 'application/x-relvia-column'

function isTablePayload(value: unknown): value is TableDragPayload {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.connectionId === 'string' &&
    typeof candidate.schema === 'string' &&
    typeof candidate.table === 'string'
  )
}

function isColumnPayload(value: unknown): value is ColumnDragPayload {
  return isTablePayload(value) && typeof (value as { column?: unknown }).column === 'string'
}

/** The table payload on a drag start (the tree's table row). */
export function setTableDragPayload(event: DragEvent, payload: TableDragPayload): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(TABLE_DRAG_MIME, JSON.stringify(payload))
  event.dataTransfer.effectAllowed = 'copy'
}

/** The column payload on a drag start (the tree's column row). */
export function setColumnDragPayload(event: DragEvent, payload: ColumnDragPayload): void {
  if (!event.dataTransfer) return
  event.dataTransfer.setData(COLUMN_DRAG_MIME, JSON.stringify(payload))
  event.dataTransfer.effectAllowed = 'copy'
}

/** Whether a drag carries either relvia payload (the canvas drop's gate). */
export function isRelviaDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  return !!types?.includes(TABLE_DRAG_MIME) || !!types?.includes(COLUMN_DRAG_MIME)
}

function readPayload<T>(event: DragEvent, mime: string, is: (value: unknown) => value is T): T | null {
  const raw = event.dataTransfer?.getData(mime)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return is(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** The table payload off a drop; null when absent or malformed. */
export function tableDragPayload(event: DragEvent): TableDragPayload | null {
  return readPayload(event, TABLE_DRAG_MIME, isTablePayload)
}

/** The column payload off a drop; null when absent or malformed. */
export function columnDragPayload(event: DragEvent): ColumnDragPayload | null {
  return readPayload(event, COLUMN_DRAG_MIME, isColumnPayload)
}
