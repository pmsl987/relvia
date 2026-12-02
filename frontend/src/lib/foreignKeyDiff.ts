/** Foreign-key-draft diff: the foreign keys section's editing-state
 *  view of what changed. The wire and the server compare the same
 *  shape (lib/parseReference carries the text; the rows here hold the
 *  parsed form). MySQL has no ALTER FOREIGN KEY — every change is a
 *  drop+add pair, so the local diff carries three words: add, drop,
 *  redefine (the bill mirror folds redefine into the pair too; the
 *  distinction is the changed-cell marks only). The NO ACTION /
 *  RESTRICT synonym folds in the comparison only.
 */

import type { ForeignKeyMeta } from '@/api/metadata'

export interface StructureDraftForeignKey {
  id: number
  origin: string | null
  name: string
  /** The referencing columns, one per row (the parts cell's list). */
  columns: string[]
  /** The reference cell's free text — the single editor. */
  referenceText: string
  /** The staged action word ('restrict' | 'cascade' | 'set null' |
   *  'no action') or '' (untouched — carry the live value). */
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

/** The actions compare through their synonym pair, case-insensitively;
 *  an untouched side ('' — the live value carries) never reads as a
 *  change. The staged words are the lowercase vocabulary, the live
 *  side the server's own spellings. */
function sameAction(live: string, staged: string): boolean {
  if (staged === '') return true
  const stagedWord = staged.trim().toLowerCase()
  const liveWord = live.trim().toLowerCase()
  return (
    stagedWord === liveWord ||
    (stagedWord === 'no action' && liveWord === 'restrict') ||
    (stagedWord === 'restrict' && liveWord === 'no action')
  )
}

export function diffForeignKeys(
  original: ForeignKeyMeta[],
  draft: StructureDraftForeignKey[],
): ForeignKeyChange[] {
  const liveByName = new Map(original.map((constraint) => [constraint.name, constraint]))
  const changes: ForeignKeyChange[] = []
  const claimed = new Set<string>()

  for (const row of draft) {
    if (row.origin === null) {
      changes.push({ kind: 'add', fk: row })
      continue
    }
    const live = liveByName.get(row.origin)
    if (!live) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    const fields: ForeignKeyField[] = []
    if (row.name.trim() !== row.origin) fields.push('name')
    if (JSON.stringify(row.columns) !== JSON.stringify(live.columns)) fields.push('columns')
    if (row.referenceText !== `${live.ref_table}(${live.ref_columns.join(', ')})`) fields.push('reference')
    if (!sameAction(live.on_update, row.onUpdate)) fields.push('on_update')
    if (!sameAction(live.on_delete, row.onDelete)) fields.push('on_delete')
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
