/** The checks grid's single column spec: display order, slot
 *  addressing, and every field mapping derive from this array — the
 *  index grid's column spec shape (lib/indexGridColumns).
 *
 *  clear is the Delete verb's staged value (undefined = the column
 *  has no empty edit state: Name the plan refuses, Enforced a
 *  toggle). toggle marks a checkbox column (no text verb). */

import type { StructureDraftCheck } from './checkDiff'

export interface CheckGridColumnSpec {
  name: string
  field: 'name' | 'expression' | 'enforced'
  clear?: string
  toggle?: boolean
}

export const CHECK_COLUMN_SPEC: readonly CheckGridColumnSpec[] = [
  { name: 'Name', field: 'name' },
  { name: 'Expression', field: 'expression', clear: '' },
  { name: 'Enforced', field: 'enforced', toggle: true },
]

/** field -> slot, for the changed-cell marks. */
export const CHECK_FIELD_COLUMNS: Record<string, number> = Object.fromEntries(
  CHECK_COLUMN_SPEC.map((column, index) => [column.field, index]),
)

/** header name -> field, for the text verbs (fill, paste) — toggle
 *  columns carry no text verb. */
export const CHECK_TEXT_COLUMNS: Partial<Record<string, string>> = Object.fromEntries(
  CHECK_COLUMN_SPEC.filter((column) => !column.toggle).map(({ name, field }) => [name, field]),
)

/** header name -> the Delete verb's staged value. */
export const CHECK_SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = Object.fromEntries(
  CHECK_COLUMN_SPEC.filter((column) => column.clear !== undefined).map(({ name, clear }) => [
    name,
    clear as string,
  ]),
)

/** The draft row's cell values, slot-aligned to CHECK_COLUMN_SPEC's
 *  order; the untouched enforced carries the current value, a brand-new
 *  row reads the server's default (ENFORCED). */
export function checkRowValues(
  row: StructureDraftCheck,
  current: { enforced?: boolean } | undefined,
): unknown[] {
  const valueOf: Record<CheckGridColumnSpec['field'], unknown> = {
    name: row.name,
    expression: row.expression,
    enforced: row.enforced ?? current?.enforced ?? true,
  }
  return CHECK_COLUMN_SPEC.map((column) => valueOf[column.field])
}
