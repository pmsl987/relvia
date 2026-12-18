import { parseIndexParts } from './parseIndexParts'

/**
 * Provisional names for new structure objects, one format per domain.
 * A suggestion is an authoring aid the reader keeps or overwrites:
 * uniqueness and legality belong to the server's gates, and the first
 * manual edit of the name retires it (the follow state lives with the
 * grid's staging verbs, not here).
 */

/** The index suggestion: the key list's column names joined under the
 *  idx_ prefix; a parts text with no plain column parts suggests
 *  nothing (the database adjudicates those). */
export function suggestIndexName(partsText: string): string {
  const columns = (parseIndexParts(partsText) ?? [])
    .map((part) => part.column ?? '')
    .filter(Boolean)
  return columns.length > 0 ? `idx_${columns.join('_')}` : ''
}

/** The foreign key suggestion: the referenced table followed by the
 *  local columns under the fk_ prefix. Either material missing
 *  suggests nothing. */
export function suggestForeignKeyName(columns: string[], referenceText: string): string {
  const table = referenceText.split('(')[0].trim().replace(/`/g, '')
  const parts = columns.filter(Boolean)
  if (table === '' || parts.length === 0) return ''
  return `fk_${table}_${parts.join('_')}`
}

/** The check suggestion: the server's own auto-name shape
 *  (<table>_chk_<n>), numbered past the names already in use — a
 *  dropped row's name is free again. */
export function suggestCheckName(table: string, existing: string[]): string {
  if (table.trim() === '') return ''
  const taken = new Set(existing.filter(Boolean))
  for (let n = 1; ; n++) {
    const name = `${table}_chk_${n}`
    if (!taken.has(name)) return name
  }
}

/** The trigger suggestion: the timing and the event under the trg_
 *  prefix — both staged, or nothing. */
export function suggestTriggerName(timing: string, event: string): string {
  const words = [timing, event]
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean)
  return words.length === 2 ? `trg_${words.join('_')}` : ''
}
