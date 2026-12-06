/** Structure-draft diff: the editing state's own view of what changed.
 *
 *  The authoritative statements come from the server's plan (it renders
 *  against the current table); this diff drives what the editor shows
 *  while editing — the changed-cell marks, the staged count, the
 *  commit verbs' enabled state. Its comparison rules mirror the
 *  server's (the nullable-column default rule, type-spelling
 *  normalization) so the marks and the review document agree.
 *
 *  Purview: display state. Structure review (tiers, SQL)
 *  belongs to the plan channel, never here. */

import type { ColumnMeta } from '@/api/metadata'

/** One draft row. `id` is the draft's own stable row identity (rows
 *  are addressed by it, not by name — names are editable); `origin`
 *  names the current column the row edits (null = a new column). Every
 *  row edits, moves, and drops freely — generated columns included
 *  (the renderer carries their expression; the review document's tier
 *  and confirmation step are the guard, not the editor). */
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
  /** The row is a member of the draft's primary key: the marked rows
   *  in draft order are the intended key (a single mark is a plain
   *  key, several are composite). */
  primary: boolean
  /** The rare attributes, in the wire's own states: 'on'/'off' stage
   *  the flag against the current one; '' leaves the on-update clause
   *  alone, 'none' stages it off, text stages it; charset '' carries
   *  the current pair, text stages it. */
  autoIncrement: 'on' | 'off'
  onUpdate: string
  charset: string
  collation: string
  invisible: 'on' | 'off'
  /** A staged delete: the row stays in the draft (dimmed, inert —
   *  the data grid's staged-delete mind) and leaves the payload as a
   *  drop; a brand-new row is deleted outright instead. */
  deleted?: boolean
}

export type StructureField =
  | 'name'
  | 'type'
  | 'nullable'
  | 'default'
  | 'comment'
  | 'primary'
  | 'position'
  | 'auto_increment'
  | 'on_update'
  | 'charset'
  | 'invisible'

export type StructureChange =
  | { kind: 'add'; column: StructureDraftColumn }
  | { kind: 'drop'; origin: string }
  | { kind: 'modify'; origin: string; column: StructureDraftColumn; fields: StructureField[] }

/** Normalize a type's spelling for comparison: lowercase with
 *  whitespace dropped outside quoted values ('VARCHAR ( 20 )' equals
 *  'varchar(20)'; enum('a b') and enum('ab') stay different — dropping
 *  an inner space would silently discard the edit) — the same normalization the
 *  server's plan applies. */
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

/** The draft row's nullability as rendered: a primary-key column is
 *  NOT NULL by the server's own rule, whatever the draft's nullable
 *  flag says — the same rule the plan applies. */
function renderedNullable(draft: StructureDraftColumn): boolean {
  return draft.nullable && !draft.primary
}

/** The current column's rare attributes in the wire's own states — the
 *  comparison baseline for the fields the draft stages over them. */
function currentAutoIncrement(current: ColumnMeta): boolean {
  return (current.extra ?? '').includes('auto_increment')
}
function currentInvisible(current: ColumnMeta): boolean {
  return (current.extra ?? '').includes('INVISIBLE')
}
function currentOnUpdate(current: ColumnMeta): string {
  const marker = (current.extra ?? '').indexOf('on update ')
  return marker >= 0 ? (current.extra as string).slice(marker + 'on update '.length).trim() : ''
}

/** Fields of one draft row that differ from its current column.
 *  `primaryKeys` lists the current key's member columns (empty = the
 *  table has none). */
export function changedFields(
  current: ColumnMeta,
  draft: StructureDraftColumn,
  primaryKeys: readonly string[] = [],
): StructureField[] {
  const fields: StructureField[] = []
  if (draft.name.trim() !== current.name) fields.push('name')
  // An empty type on a claimed row carries the current type (the plan's
  // own render rule) — not an edit.
  if (draft.type.trim() !== '' && foldType(draft.type) !== foldType(current.type)) {
    fields.push('type')
  }
  if (renderedNullable(draft) !== current.nullable) fields.push('nullable')
  if (normalizeDefault(draft.default, draft.nullable) !==
      normalizeDefault(current.default ?? null, current.nullable)) {
    fields.push('default')
  }
  if (draft.primary !== primaryKeys.includes(current.name)) fields.push('primary')
  if (draft.comment !== current.comment) fields.push('comment')
  // The rare attributes are always present (the draft stages the
  // wire's own states from the current column at load); a field fires
  // when its staged state diverges from the current one.
  const onAuto = draft.autoIncrement === 'on'
  if (onAuto !== currentAutoIncrement(current)) fields.push('auto_increment')
  if (draft.onUpdate !== currentOnUpdate(current)) fields.push('on_update')
  if (draft.charset !== (current.charset ?? '') ||
      draft.collation !== (current.collation ?? '')) {
    fields.push('charset')
  }
  const onInvisible = draft.invisible === 'on'
  if (onInvisible !== currentInvisible(current)) fields.push('invisible')
  return fields
}

/** The rows already sitting in a mutual order the plan keeps: the
 * longest strictly increasing subsequence of current indices in draft
 * order — the same rule the server-side plan's position clauses
 * follow (fewest statements; a vanishing row never shifts its
 * neighbors). */
function slotStays(orderIndices: number[]): Set<number> {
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

/** The draft's change list: adds (new rows), drops (current columns no
 *  row claims), and modifies with their changed fields (a rename is a
 *  modify whose fields include 'name'; a move adds 'position' —
 *  the draft's order is the intended column order, the same rule the
 *  plan's AFTER/FIRST clauses follow). `primaryKeys` lists the current
 *  key's member columns. */
export function diffStructure(
  original: ColumnMeta[],
  draft: StructureDraftColumn[],
  primaryKeys: readonly string[] = [],
): StructureChange[] {
  const currentByName = new Map(original.map((column) => [column.name, column]))
  const changes: StructureChange[] = []
  const claimed = new Set<string>()

  // Moves: of the claimed rows' current indices in draft order, the
  // longest already-sorted subsequence stays put and the rest count
  // as moved.
  const claimedOrder: Array<{ id: number; origin: string; currentIndex: number }> = []
  for (const row of draft) {
    if (row.origin === null) continue
    const currentIndex = original.findIndex((column) => column.name === row.origin)
    if (currentIndex >= 0) claimedOrder.push({ id: row.id, origin: row.origin, currentIndex })
  }
  const movedRowIds = new Set<number>()
  const stays = slotStays(claimedOrder.map((entry) => entry.currentIndex))
  claimedOrder.forEach((entry, position) => {
    if (!stays.has(position)) movedRowIds.add(entry.id)
  })

  for (const column of draft) {
    if (column.origin === null) {
      changes.push({ kind: 'add', column })
      continue
    }
    const current = currentByName.get(column.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(column.origin)
    const fields = changedFields(current, column, primaryKeys)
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
