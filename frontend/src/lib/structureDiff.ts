/** Structure-draft diff: the editing state's own view of what changed.
 *
 *  The authoritative statements come from the server's plan (it renders
 *  against the live table); this diff drives what the editor shows
 *  while editing — the changed-cell marks, the staged count, the
 *  commit verbs' enabled state. Its comparison rules mirror the
 *  server's (the nullable-column default rule, type-spelling folding)
 *  so the marks and the bill agree.
 *
 *  Purview: display state. Structure review (tiers, prechecks, SQL)
 *  belongs to the plan channel, never here. */

import type { ColumnMeta } from '@/api/metadata'

/** One draft row. `id` is the draft's own stable row identity (rows
 *  are addressed by it, not by name — names are editable); `origin`
 *  names the live column the row edits (null = a new column). Every
 *  row edits, moves, and drops freely — generated columns included
 *  (the renderer carries their expression; the bill's tier and ritual
 *  are the guard, not the editor). */
export interface StructureDraftColumn {
  id: number
  origin: string | null
  name: string
  type: string
  nullable: boolean
  /** Three-state: null = no clause, 'NULL' = DEFAULT NULL, '' =
   *  DEFAULT ''. */
  default: string | null
  comment: string
  /** A staged delete: the row stays in the draft (dimmed, inert —
   *  the data grid's staged-delete mind) and leaves the payload as a
   *  drop; a brand-new row is deleted outright instead. */
  deleted?: boolean
}

export type StructureField = 'name' | 'type' | 'nullable' | 'default' | 'comment' | 'position'

export type StructureChange =
  | { kind: 'add'; column: StructureDraftColumn }
  | { kind: 'drop'; origin: string }
  | { kind: 'modify'; origin: string; column: StructureDraftColumn; fields: StructureField[] }

/** The five edited attributes' draft order (grid column order). */
export const STRUCTURE_FIELDS: StructureField[] = ['name', 'type', 'nullable', 'default', 'comment']

/** Fold a type's spelling for comparison: lowercase with whitespace
 *  dropped outside quoted values ('VARCHAR ( 20 )' equals
 *  'varchar(20)'; enum('a b') and enum('ab') stay different — dropping
 *  an inner space would swallow the edit) — the same fold the server's
 *  plan applies. */
function foldType(text: string): string {
  const lowered = text.toLowerCase()
  let folded = ''
  let inQuote = false
  for (let index = 0; index < lowered.length; index++) {
    const ch = lowered[index]
    if (inQuote) {
      folded += ch
      if (ch === "'") {
        if (lowered[index + 1] === "'") {
          folded += "'"
          index++
        } else {
          inQuote = false
        }
      }
      continue
    }
    if (ch === "'") {
      inQuote = true
      folded += ch
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue
    folded += ch
  }
  return folded
}

/** Normalize a default under the nullable rule: on a nullable column
 *  an explicit 'NULL' is the same clause as none (both server
 *  spellings, one clause). */
function normalizeDefault(value: string | null, nullable: boolean): string | null {
  if (nullable && value === 'NULL') return null
  return value
}

/** Fields of one draft row that differ from its live column. */
export function changedFields(live: ColumnMeta, draft: StructureDraftColumn): StructureField[] {
  const fields: StructureField[] = []
  if (draft.name.trim() !== live.name) fields.push('name')
  if (foldType(draft.type) !== foldType(live.type)) fields.push('type')
  if (draft.nullable !== live.nullable) fields.push('nullable')
  if (normalizeDefault(draft.default, draft.nullable) !==
      normalizeDefault(live.default ?? null, live.nullable)) {
    fields.push('default')
  }
  if (draft.comment !== live.comment) fields.push('comment')
  return fields
}

/** The rows already sitting in a mutual order the plan keeps: the
 * longest strictly increasing subsequence of live indices in draft
 * order — the same rule the server-side plan's seat clauses follow
 * (fewest statements; a vanishing row never shifts its neighbors). */
function seatStays(orderIndices: number[]): Set<number> {
  const stays = new Set<number>()
  if (orderIndices.length === 0) return stays
  const tails: number[] = [] // positions of candidate subsequence tails
  const prev = new Array<number>(orderIndices.length).fill(-1)
  orderIndices.forEach((value, index) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (orderIndices[tails[mid]] < value) low = mid + 1
      else high = mid
    }
    if (low > 0) prev[index] = tails[low - 1]
    if (low < tails.length) tails[low] = index
    else tails.push(index)
  })
  for (let walk = tails[tails.length - 1]; walk >= 0; walk = prev[walk]) {
    stays.add(walk)
  }
  return stays
}

/** The draft's change list: adds (new rows), drops (live columns no
 *  row claims), and modifies with their changed fields (a rename is a
 *  modify whose fields include 'name'; a seat move adds 'position' —
 *  the draft's order is the intended column order, the same rule the
 *  plan's AFTER/FIRST clauses follow). */
export function diffStructure(original: ColumnMeta[], draft: StructureDraftColumn[]): StructureChange[] {
  const liveByName = new Map(original.map((column) => [column.name, column]))
  const changes: StructureChange[] = []
  const claimed = new Set<string>()

  // Seat marks: the claimed rows' live indices in draft order, the
  // longest already-sorted subsequence stays put, the rest moved.
  const claimedOrder: Array<{ id: number; origin: string; liveIndex: number }> = []
  for (const row of draft) {
    if (row.origin === null) continue
    const liveIndex = original.findIndex((column) => column.name === row.origin)
    if (liveIndex >= 0) claimedOrder.push({ id: row.id, origin: row.origin, liveIndex })
  }
  const movedRowIds = new Set<number>()
  const stays = seatStays(claimedOrder.map((entry) => entry.liveIndex))
  claimedOrder.forEach((entry, position) => {
    if (!stays.has(position)) movedRowIds.add(entry.id)
  })

  for (const column of draft) {
    if (column.origin === null) {
      changes.push({ kind: 'add', column })
      continue
    }
    const live = liveByName.get(column.origin)
    if (!live) continue // a vanished origin is the plan channel's error to raise
    claimed.add(column.origin)
    const fields = changedFields(live, column)
    if (movedRowIds.has(column.id)) {
      fields.push('position')
    }
    if (fields.length > 0) {
      changes.push({ kind: 'modify', origin: column.origin, column, fields })
    }
  }
  for (const column of original) {
    if (!claimed.has(column.name)) {
      changes.push({ kind: 'drop', origin: column.name })
    }
  }
  return changes
}
