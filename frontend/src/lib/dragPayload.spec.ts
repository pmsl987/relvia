import { describe, expect, it } from 'vitest'
import {
  COLUMN_DRAG_MIME,
  TABLE_DRAG_MIME,
  columnDragPayload,
  isRelviaDrag,
  setColumnDragPayload,
  setTableDragPayload,
  tableDragPayload,
} from './dragPayload'

// The tree→canvas drag payload is a cross-feature wire protocol: the
// round trip and the malformed-payload contract pin both ends to the
// one owner.

/** A DragEvent stand-in over an in-memory MIME store (the runner has
 *  no drag stack). */
function dragEvent(entries: Record<string, string> = {}): DragEvent {
  const store = new Map(Object.entries(entries))
  return {
    dataTransfer: {
      setData: (type: string, value: string) => store.set(type, value),
      getData: (type: string) => store.get(type) ?? '',
      types: [...store.keys()],
      effectAllowed: 'none',
    },
  } as unknown as DragEvent
}

describe('the drag payload protocol', () => {
  it('a table payload round-trips through set and read', () => {
    const event = dragEvent()
    setTableDragPayload(event, { connectionId: 'c1', schema: 's', table: 't' })
    expect(tableDragPayload(event)).toEqual({ connectionId: 'c1', schema: 's', table: 't' })
    expect(event.dataTransfer?.effectAllowed).toBe('copy')
  })

  it('a column payload round-trips with the column field riding along', () => {
    const event = dragEvent()
    setColumnDragPayload(event, {
      connectionId: 'c1',
      schema: 's',
      table: 't',
      column: 'id',
    })
    expect(columnDragPayload(event)).toEqual({
      connectionId: 'c1',
      schema: 's',
      table: 't',
      column: 'id',
    })
  })

  it('a malformed or foreign payload reads as no-drop, never as a corrupted drop', () => {
    expect(
      tableDragPayload(dragEvent({ [TABLE_DRAG_MIME]: '{not json' })),
    ).toBeNull()
    expect(
      tableDragPayload(
        dragEvent({ [TABLE_DRAG_MIME]: JSON.stringify({ connectionId: 1 }) }),
      ),
    ).toBeNull()
    expect(
      columnDragPayload(
        dragEvent({ [COLUMN_DRAG_MIME]: JSON.stringify({ connectionId: 'c1' }) }),
      ),
    ).toBeNull()
    expect(isRelviaDrag(dragEvent({ 'text/plain': 'x' }))).toBe(false)
    expect(isRelviaDrag(dragEvent({ [TABLE_DRAG_MIME]: '' }))).toBe(true)
  })
})
