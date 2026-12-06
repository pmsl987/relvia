/** The index grid's single column spec: display order, slot
 *  addressing, and every field mapping derive from this array —
 *  adding a column is one entry, reordering is moving it.
 *
 *  clear is the Delete verb's staged value (undefined = the column
 *  has no empty edit state: Name the plan refuses, Unique a toggle;
 *  Columns' empty key list the plan refuses — an index needs at
 *  least one part). toggle marks a checkbox column (no text verb). */

import type { StructureDraftIndex } from './indexDiff'

export interface IndexGridColumnSpec {
  name: string
  field: 'name' | 'kind' | 'unique' | 'parts' | 'comment'
  clear?: string
  toggle?: boolean
}

export const INDEX_COLUMN_SPEC: readonly IndexGridColumnSpec[] = [
  { name: 'Name', field: 'name' },
  { name: 'Columns', field: 'parts', clear: '' },
  { name: 'Unique', field: 'unique', toggle: true },
  { name: 'Kind', field: 'kind', clear: '' },
  { name: 'Comment', field: 'comment', clear: '' },
]

/** field -> slot, for the changed-cell marks. */
export const INDEX_FIELD_COLUMNS: Record<string, number> = Object.fromEntries(
  INDEX_COLUMN_SPEC.map((column, index) => [column.field, index]),
)

/** header name -> field, for the text verbs (fill, paste) — toggle
 *  columns carry no text verb. */
export const INDEX_TEXT_COLUMNS: Partial<Record<string, string>> = Object.fromEntries(
  INDEX_COLUMN_SPEC.filter((column) => !column.toggle).map(({ name, field }) => [name, field]),
)

/** header name -> the Delete verb's staged value. */
export const INDEX_SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = Object.fromEntries(
  INDEX_COLUMN_SPEC.filter((column) => column.clear !== undefined).map(({ name, clear }) => [
    name,
    clear as string,
  ]),
)

/** The draft row's cell values, slot-aligned to INDEX_COLUMN_SPEC's
 *  order; the untouched kind and unique carry the current values. */
export function indexRowValues(
  row: StructureDraftIndex,
  current: { kind?: string; unique?: boolean; comment?: string } | undefined,
): unknown[] {
  const kind = row.kind !== '' ? row.kind.toUpperCase() : current?.kind ?? 'BTREE'
  const valueOf: Record<IndexGridColumnSpec['field'], unknown> = {
    name: row.name,
    parts: row.partsText,
    unique: row.unique ?? current?.unique ?? false,
    kind,
    comment: row.comment ?? current?.comment ?? '',
  }
  return INDEX_COLUMN_SPEC.map((column) => valueOf[column.field])
}
