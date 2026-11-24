/**
 * The in-cell editor descriptor: what a host maps its columns onto.
 * The date/time kinds stay bare strings — they are the common case and
 * narrow with a typeof check; the structured kinds carry their own
 * configuration. The grid stays dialect-free: option vocabularies and
 * type tables live with the hosts.
 */

import type { DateInputKind } from '@/lib/dateInput'
import type { ResultColumn } from '@/api/query'

export type CellEditor =
  | DateInputKind
  | { kind: 'combobox'; options: readonly string[] }
  | { kind: 'checkbox'; disabled?: boolean }

/** The host's per-cell mapping (its dialect's vocabulary); null keeps
 *  the plain text input. The focused row's values ride along for
 *  editors whose vocabulary depends on the row (the Default column's
 *  options follow the row's type family); implementations may ignore
 *  them. */
export type CellEditorFn = (
  column: ResultColumn,
  row: readonly unknown[] | null,
) => CellEditor | null

export function dateKindOf(editor: CellEditor | null | undefined): DateInputKind | null {
  return typeof editor === 'string' ? editor : null
}

export function comboOptionsOf(
  editor: CellEditor | null | undefined,
): readonly string[] | null {
  if (editor !== null && editor !== undefined && typeof editor !== 'string') {
    return editor.kind === 'combobox' ? editor.options : null
  }
  return null
}

export function isCheckboxEditor(editor: CellEditor | null | undefined): boolean {
  return editor !== null && editor !== undefined && typeof editor !== 'string' && editor.kind === 'checkbox'
}

/** Whether the row's checkbox cell is a display, not a verb — the
 *  host's declaration (a primary member's Null cell, painted by the
 *  plan's own fold). */
export function checkboxDisabledOf(editor: CellEditor | null | undefined): boolean {
  return editor !== null && editor !== undefined && typeof editor !== 'string' &&
    editor.kind === 'checkbox' && editor.disabled === true
}
