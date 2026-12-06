/** Check-draft diff: the checks section's editing-state view of what
 *  changed. The wire and the server compare the same shape. MySQL has
 *  no rename or in-place rewrite for a check constraint — every
 *  definition change is a drop+add pair, so the local diff carries
 *  three words: add, drop, redefine (the distinction is the
 *  changed-cell marks only). The condition compares by its trimmed
 *  text: the server trims at render, and re-spelled-but-equivalent
 *  conditions stage a pair whose reload shows the server's own
 *  spelling.
 */

import type { CheckMeta } from '@/api/metadata'

export interface StructureDraftCheck {
  id: number
  origin: string | null
  name: string
  /** The bare condition verbatim (the rendered clause wraps its own
   *  parentheses). */
  expression: string
  /** Three-state: null = untouched (carry the current flag). */
  enforced: boolean | null
  /** A staged delete (a brand-new row leaves outright). */
  deleted?: boolean
}

export type CheckField = 'name' | 'expression' | 'enforced'

export type CheckChange =
  | { kind: 'add'; check: StructureDraftCheck }
  | { kind: 'drop'; origin: string }
  | { kind: 'redefine'; origin: string; check: StructureDraftCheck; fields: CheckField[] }

export function diffChecks(original: CheckMeta[], draft: StructureDraftCheck[]): CheckChange[] {
  const currentByName = new Map(original.map((constraint) => [constraint.name, constraint]))
  const changes: CheckChange[] = []
  const claimed = new Set<string>()

  for (const row of draft) {
    if (row.origin === null) {
      changes.push({ kind: 'add', check: row })
      continue
    }
    const current = currentByName.get(row.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    const fields: CheckField[] = []
    if (row.name.trim() !== row.origin) fields.push('name')
    if (row.expression.trim() !== current.expression) fields.push('expression')
    if (row.enforced !== null && row.enforced !== current.enforced) fields.push('enforced')
    if (fields.length > 0) {
      changes.push({ kind: 'redefine', origin: row.origin, check: row, fields })
    }
  }
  for (const constraint of original) {
    if (!claimed.has(constraint.name)) {
      changes.push({ kind: 'drop', origin: constraint.name })
    }
  }
  return changes
}
