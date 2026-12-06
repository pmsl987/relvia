/** The triggers grid's single column spec: display order, slot
 *  addressing, and every field mapping derive from this array — the
 *  checks grid's column spec shape (lib/checkGridColumns).
 *
 *  clear is the Delete verb's staged value (undefined = the column
 *  has no empty edit state: Name the plan refuses, Timing/Event words
 *  the plan refuses — clearing stages a state that cannot render).
 *  The execution order is the server's slot restore's business; no
 *  order column exists here. */

import type { StructureDraftTrigger } from './triggerDiff'

export interface TriggerGridColumnSpec {
  name: string
  field: 'name' | 'timing' | 'event' | 'body'
  clear?: string
}

export const TRIGGER_COLUMN_SPEC: readonly TriggerGridColumnSpec[] = [
  { name: 'Name', field: 'name' },
  { name: 'Timing', field: 'timing' },
  { name: 'Event', field: 'event' },
  { name: 'Definition', field: 'body', clear: '' },
]

/** field -> slot, for the changed-cell marks. */
export const TRIGGER_FIELD_COLUMNS: Record<string, number> = Object.fromEntries(
  TRIGGER_COLUMN_SPEC.map((column, index) => [column.field, index]),
)

/** header name -> field, for the text verbs (fill, paste). */
export const TRIGGER_TEXT_COLUMNS: Partial<Record<string, string>> = Object.fromEntries(
  TRIGGER_COLUMN_SPEC.map(({ name, field }) => [name, field]),
)

/** header name -> the Delete verb's staged value. */
export const TRIGGER_SELECTION_CLEAR_TEXT: Partial<Record<string, string>> = Object.fromEntries(
  TRIGGER_COLUMN_SPEC.filter((column) => column.clear !== undefined).map(({ name, clear }) => [
    name,
    clear as string,
  ]),
)

/** The draft row's cell values, slot-aligned to TRIGGER_COLUMN_SPEC's
 *  order; every field stages what it shows — there is no untouched
 *  default display (unlike the checks grid's enforced stand-in). */
export function triggerRowValues(row: StructureDraftTrigger): unknown[] {
  const valueOf: Record<TriggerGridColumnSpec['field'], unknown> = {
    name: row.name,
    timing: row.timing,
    event: row.event,
    body: row.body,
  }
  return TRIGGER_COLUMN_SPEC.map((column) => valueOf[column.field])
}
