/** The foreign keys grid's single column spec: display order, slot
 *  addressing, and every field mapping derive from this array — the
 *  index grid's column spec shape (lib/indexGridColumns).
 *
 *  clear is the Delete verb's staged value (undefined = the column
 *  has no empty edit state: Name the plan refuses, the actions are a
 *  choice list; Columns and Reference clear to empty text). */

import { ddlActionWord } from '@/lib/foreignKeyActions'

export interface ForeignKeyGridColumnSpec {
  name: string
  field: 'name' | 'columns' | 'reference' | 'on_update' | 'on_delete'
  clear?: string
}

export const FOREIGN_KEY_COLUMN_SPEC: readonly ForeignKeyGridColumnSpec[] = [
  { name: 'Name', field: 'name' },
  { name: 'Columns', field: 'columns', clear: '' },
  { name: 'Reference', field: 'reference', clear: '' },
  { name: 'On Update', field: 'on_update', clear: '' },
  { name: 'On Delete', field: 'on_delete', clear: '' },
]

/** field -> slot, for the changed-cell marks. */
export const FOREIGN_KEY_FIELD_COLUMNS: Record<string, number> = Object.fromEntries(
  FOREIGN_KEY_COLUMN_SPEC.map((column, index) => [column.field, index]),
)

/** header name -> field, for the text verbs (fill, paste). */
export const FOREIGN_KEY_TEXT_COLUMNS: Partial<Record<string, string>> = Object.fromEntries(
  FOREIGN_KEY_COLUMN_SPEC.map(({ name, field }) => [name, field]),
)

/** header name -> the Delete verb's staged value. */
export const FOREIGN_KEY_SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = Object.fromEntries(
  FOREIGN_KEY_COLUMN_SPEC.filter((column) => column.clear !== undefined).map(({ name, clear }) => [
    name,
    clear as string,
  ]),
)

/** The draft row's cell values, slot-aligned to FOREIGN_KEY_COLUMN_SPEC's
 *  order; the staged actions render in their DDL spellings, the
 *  untouched ones carry the current values. */
export function foreignKeyRowValues(
  row: { name: string; columnsText: string; referenceText: string; onUpdate: string; onDelete: string },
  current: { on_update?: string; on_delete?: string } | undefined,
): unknown[] {
  const valueOf: Record<ForeignKeyGridColumnSpec['field'], unknown> = {
    name: row.name,
    columns: row.columnsText,
    reference: row.referenceText,
    on_update: row.onUpdate !== '' ? ddlActionWord(row.onUpdate) : current?.on_update ?? 'NO ACTION',
    on_delete: row.onDelete !== '' ? ddlActionWord(row.onDelete) : current?.on_delete ?? 'NO ACTION',
  }
  return FOREIGN_KEY_COLUMN_SPEC.map((column) => valueOf[column.field])
}
