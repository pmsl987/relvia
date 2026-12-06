/** Foreign-key-draft diff: the foreign keys section's editing-state
 *  view of what changed. The wire and the server compare the same
 *  shape (lib/parseReference carries the text; the rows here hold the
 *  parsed form). MySQL has no ALTER FOREIGN KEY — every change is a
 *  drop+add pair, so the local diff carries three words: add, drop,
 *  redefine (the review document's mirror also merges redefine into
 *  the pair; the distinction is the changed-cell marks only). The
 *  NO ACTION / RESTRICT synonym counts as equal in the comparison
 *  only.
 */

import type { ForeignKeyMeta } from '@/api/metadata'
import { sameActionWords } from '@/lib/foreignKeyActions'

export interface StructureDraftForeignKey {
  id: number
  origin: string | null
  name: string
  /** The referencing columns, one per row (the parts cell's list). */
  columns: string[]
  /** The reference cell's free text — the single editor. */
  referenceText: string
  /** The staged action word ('restrict' | 'cascade' | 'set null' |
   *  'no action') or '' (untouched — carry the current value). */
  onUpdate: string
  onDelete: string
  /** A staged delete (a brand-new row leaves outright). */
  deleted?: boolean
}

export type ForeignKeyField =
  | 'name'
  | 'columns'
  | 'reference'
  | 'on_update'
  | 'on_delete'

export type ForeignKeyChange =
  | { kind: 'add'; fk: StructureDraftForeignKey }
  | { kind: 'drop'; origin: string }
  | { kind: 'redefine'; origin: string; fk: StructureDraftForeignKey; fields: ForeignKeyField[] }

/** The actions compare through the shared synonym rule; an untouched
 *  side ('' — the current value carries) never reads as a change. The
 *  staged words are the lowercase set, the current side the server's own
 *  spellings. */
function sameAction(current: string, staged: string): boolean {
  return staged === '' || sameActionWords(current, staged)
}

export function diffForeignKeys(
  original: ForeignKeyMeta[],
  draft: StructureDraftForeignKey[],
): ForeignKeyChange[] {
  const currentByName = new Map(original.map((constraint) => [constraint.name, constraint]))
  const changes: ForeignKeyChange[] = []
  const claimed = new Set<string>()

  for (const row of draft) {
    if (row.origin === null) {
      changes.push({ kind: 'add', fk: row })
      continue
    }
    const current = currentByName.get(row.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    const fields: ForeignKeyField[] = []
    if (row.name.trim() !== row.origin) fields.push('name')
    if (JSON.stringify(row.columns) !== JSON.stringify(current.columns)) fields.push('columns')
    if (row.referenceText !== `${current.ref_table}(${current.ref_columns.join(', ')})`) fields.push('reference')
    if (!sameAction(current.on_update, row.onUpdate)) fields.push('on_update')
    if (!sameAction(current.on_delete, row.onDelete)) fields.push('on_delete')
    if (fields.length > 0) {
      changes.push({ kind: 'redefine', origin: row.origin, fk: row, fields })
    }
  }
  for (const constraint of original) {
    if (!claimed.has(constraint.name)) {
      changes.push({ kind: 'drop', origin: constraint.name })
    }
  }
  return changes
}
