/** Index-draft diff: the index grid's editing-state view of what
 *  changed — the sibling of structureDiff for the index grid.
 *
 *  The authoritative statements come from the server's plan; this diff
 *  drives the changed-cell marks and the staged count while editing.
 *  Its comparison rules mirror the server's indexChanges (kind
 *  normalization, the parts-list comparison, prefix 0 ≡ whole,
 *  decorations outside the definition) so the marks and the review
 *  document agree.
 *
 *  Purview: display state. Structure review (tiers, SQL) belongs to
 *  the plan channel, never here. */

import type { IndexMeta, IndexPartMeta } from '@/api/metadata'
import { parseIndexParts } from '@/lib/parseIndexParts'

/** One draft row. Same identity mind as the column draft: `id` is the
 *  stable row identity, `origin` names the current index (null = new). */
export interface StructureDraftIndex {
  id: number
  origin: string | null
  name: string
  /** 'btree' | 'hash' | 'fulltext' | 'spatial' | '' (untouched). */
  kind: string
  /** null = untouched (carry the current flag). */
  unique: boolean | null
  /** The parts cell's free text — the single editor for all parts. */
  partsText: string
  /** 'on' | 'off' | '' (untouched). */
  invisible: 'on' | 'off' | ''
  /** null = untouched; '' stages a clear. */
  comment: string | null
  /** A staged delete (the data grid's staged-delete mind); a
   *  brand-new row is deleted outright instead. */
  deleted?: boolean
}

export type IndexField = 'name' | 'kind' | 'unique' | 'parts' | 'invisible' | 'comment'

export type IndexChange =
  | { kind: 'add'; index: StructureDraftIndex }
  | { kind: 'drop'; origin: string }
  | { kind: 'rename'; origin: string; index: StructureDraftIndex }
  | { kind: 'redefine'; origin: string; index: StructureDraftIndex; fields: IndexField[] }

/** Resolve an index kind's staged word against the current one: ''
 *  carries the current kind (or 'BTREE' — the server default). The
 *  staged words are the wire's lowercase words; the current kind arrives
 *  already normalized by the server's read path (RTREE never reaches
 *  the client). */
function effectiveKind(staged: string, current: string): string {
  if (staged !== '') return staged.toUpperCase()
  if (current !== '') return current
  return 'BTREE'
}

/** Turn one parts text into comparable part rows; null when the text
 *  does not parse (the plan channel judges — a null compares as
 *  changed, which is honest: the cell is mid-edit). */
function parseForCompare(draft: StructureDraftIndex): IndexPartMeta[] | null {
  const parsed = parseIndexParts(draft.partsText)
  if (parsed === null) return null
  return parsed.map((part) => ({
    column: part.column ?? '',
    prefix: part.prefix ?? 0,
    desc: part.desc ?? false,
    expression: part.expression ?? '',
  }))
}

/** Compare two part lists under the plan's comparison rules: prefix
 *  0 ≡ whole, the wire's omitted zero fields (desc/prefix/expression)
 *  count as their defaults, expression text through the quote-aware
 *  normalization (the same normalization the server reuses from its
 *  type comparison). */
function sameParts(current: readonly IndexPartMeta[], draft: readonly IndexPartMeta[]): boolean {
  if (current.length !== draft.length) return false
  return current.every((part, index) => {
    const other = draft[index]
    if ((part.desc ?? false) !== (other.desc ?? false)) return false
    if ((part.expression ?? '') !== '' || (other.expression ?? '') !== '') {
      return foldText(part.expression ?? '') === foldText(other.expression ?? '')
    }
    if ((part.column ?? '') !== (other.column ?? '')) return false
    return (part.prefix ?? 0) === (other.prefix ?? 0)
  })
}

/** The quote-aware lowercase normalization — structureDiff's foldType
 *  reused (the server normalizes expression text with its type
 *  normalizer; the mirrors must not drift apart, so they share one
 *  implementation). */
function foldText(text: string): string {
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

/** Fields of one draft row that differ from its current index. The
 *  name-only case never reaches here (the caller classifies the
 *  rename separately). */
export function changedIndexFields(current: IndexMeta, draft: StructureDraftIndex): IndexField[] {
  const fields: IndexField[] = []
  if (effectiveKind(draft.kind, current.kind) !== current.kind) fields.push('kind')
  if ((draft.unique ?? current.unique) !== current.unique) fields.push('unique')
  const draftParts = parseForCompare(draft)
  if (draftParts === null || !sameParts(current.parts ?? [], draftParts)) fields.push('parts')
  if ((draft.invisible === 'on') !== (current.invisible ?? false) && draft.invisible !== '') {
    fields.push('invisible')
  }
  if (draft.comment !== null && draft.comment !== (current.comment ?? '')) {
    fields.push('comment')
  }
  return fields
}

/** The index draft's change list: adds, drops (current indexes no row
 *  claims), renames (name-only), and redefines (definition or
 *  decoration changes, with their changed fields). PRIMARY never
 *  appears — the caller builds the draft from the secondary indexes. */
export function diffIndexes(
  original: IndexMeta[],
  draft: StructureDraftIndex[],
): IndexChange[] {
  const currentByName = new Map(original.map((index) => [index.name, index]))
  const changes: IndexChange[] = []
  const claimed = new Set<string>()

  for (const row of draft) {
    if (row.origin === null) {
      changes.push({ kind: 'add', index: row })
      continue
    }
    const current = currentByName.get(row.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    if (row.name.trim() !== row.origin) {
      const fields = changedIndexFields(current, row)
      changes.push(
        fields.length > 0
          ? { kind: 'redefine', origin: row.origin, index: row, fields: ['name', ...fields] }
          : { kind: 'rename', origin: row.origin, index: row },
      )
      continue
    }
    const fields = changedIndexFields(current, row)
    if (fields.length > 0) {
      changes.push({ kind: 'redefine', origin: row.origin, index: row, fields })
    }
  }
  for (const index of original) {
    if (index.name !== 'PRIMARY' && !claimed.has(index.name)) {
      changes.push({ kind: 'drop', origin: index.name })
    }
  }
  return changes
}
