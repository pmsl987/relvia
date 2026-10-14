/**
 * Reactive bridge + shared column-truncation logic between the X6 canvas
 * and the vue-shape node components. Columns stay in original schema
 * order — no automatic reordering, no jumping when connections change.
 */
import { reactive } from 'vue'
import type { MetaTable } from './relationTypes'

/** Connected-column names per table (manual relations + declared FKs). */
export const erColumnData = reactive<Record<string, string[]>>({})

/** One edge of a column's relation list (see erColumnRelations). */
export interface ColumnRelation {
  relationId: string
  otherTable: string
  otherColumn: string
  side: 'from' | 'to'
  myCard: '1' | 'N'
}

/**
 * Relations per column, keyed "table.column". Backs the persistent
 * quick-edit toggles: degree 1 → direct [1]/[N], degree ≥2 → count chip
 * opening a per-relation popover. Synced from the relations list.
 */
export const erColumnRelations = reactive<Record<string, ColumnRelation[]>>({})

/** Relation ids whose edges are highlighted (the hovered column row). */
export const erHoveredRelations = reactive(new Set<string>())

export function setHoveredRelations(ids: string[]): void {
  erHoveredRelations.clear()
  for (const id of ids) erHoveredRelations.add(id)
}

/** Per-card expanded state (module-level: survives canvas re-renders). */
export const erExpandedTables = reactive(new Set<string>())

export const COLUMN_SHOW_LIMIT = 10

export interface DisplayColumn {
  name: string
  is_primary: boolean
  role: 'pk' | 'connected' | 'other'
}

/**
 * Columns visible on a card, in original schema order (stable — no
 * reordering when connections change). PK + connected columns are always
 * included; non-connected fill remaining slots up to COLUMN_SHOW_LIMIT.
 */
export function visibleColumnsOf(
  table: MetaTable,
  connectedColumns: string[],
  isExpanded: boolean,
): DisplayColumn[] {
  if (isExpanded) {
    return table.columns.map((column) => ({
      name: column.name,
      is_primary: column.is_primary,
      role: (column.is_primary ? 'pk' : connectedColumns.includes(column.name) ? 'connected' : 'other') as DisplayColumn['role'],
    }))
  }

  const connected = new Set(connectedColumns)

  // Identify must-show columns (PK + connected) for the slot budget.
  const mustShow = new Set<string>()
  for (const column of table.columns) {
    if (column.is_primary || connected.has(column.name)) {
      mustShow.add(column.name)
    }
  }

  // Walk in schema order: must-show always included, others fill slots.
  const otherLimit = Math.max(0, COLUMN_SHOW_LIMIT - mustShow.size)
  let otherShown = 0
  const shown: DisplayColumn[] = []
  for (const column of table.columns) {
    if (mustShow.has(column.name)) {
      shown.push({
        name: column.name,
        is_primary: column.is_primary,
        role: column.is_primary ? 'pk' : 'connected',
      })
    } else if (otherShown < otherLimit) {
      shown.push({ name: column.name, is_primary: false, role: 'other' })
      otherShown++
    }
  }

  return shown
}
