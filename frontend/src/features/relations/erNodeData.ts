/**
 * Canvas-side card state. Everything a card needs beyond its structural
 * snapshot is DERIVED from the relations store (single source of truth)
 * — never manually synced. The derivations are built once (lazy
 * singleton) and shared by every card and the canvas itself.
 *
 * Remaining write-state, by design: erExpandedTables (UI collapse state)
 * and erHoveredRelations (transient hover emphasis) — both are genuinely
 * user-owned session state, not projections of store data.
 */
import { computed, reactive } from 'vue'
import type { ComputedRef } from 'vue'
import { useRelationsStore } from '@/stores/relations'
import { relationEndpoints, tableRefKey, type TableRef } from './relationTypes'

/** One edge of a column's relation list (see columnRelationsIndex). */
export interface ColumnRelation {
  relationId: string
  otherTable: string
  otherColumn: string
  /** Instance label of the other endpoint (cross-instance edges). */
  otherLabel: string
  side: 'from' | 'to'
  myCard: '1' | 'N'
}

/** Per-card expanded state (module-level: survives canvas re-renders). */
export const erExpandedTables = reactive(new Set<string>())

/** Relation ids whose edges are highlighted (the hovered column row). */
export const erHoveredRelations = reactive(new Set<string>())

export function setHoveredRelations(ids: string[]): void {
  erHoveredRelations.clear()
  for (const id of ids) erHoveredRelations.add(id)
}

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
  table: { columns: { name: string; is_primary: boolean }[] },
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

interface CardState {
  /** Composite node key → connected column names. */
  connectedColumnsByKey: ComputedRef<Record<string, string[]>>
  /** `${nodeKey}.${column}` → the column's relations (quick-edit index). */
  columnRelationsIndex: ComputedRef<Record<string, ColumnRelation[]>>
  /** Connection id → display label. */
  connectionLabels: ComputedRef<Record<string, string>>
}

/** Lazy singleton: built on first use, when pinia is guaranteed active. */
let cardState: CardState | null = null

/** Store-derived card state shared by the canvas and every card. */
export function useErCardState(): CardState {
  if (cardState) return cardState
  const store = useRelationsStore()

  cardState = {
    connectedColumnsByKey: computed(() => {
      const map: Record<string, string[]> = {}
      const note = (ref: TableRef, column: string) => {
        ;(map[tableRefKey(ref)] ??= []).push(column)
      }
      for (const relation of store.relations) {
        const [from, to] = relationEndpoints(relation)
        note(from, relation.from_column)
        note(to, relation.to_column)
      }
      return map
    }),

    columnRelationsIndex: computed(() => {
      const labels = store.connectionNameById
      const index: Record<string, ColumnRelation[]> = {}
      for (const relation of store.relations) {
        const [from, to] = relationEndpoints(relation)
        const push = (
          mine: TableRef,
          mineColumn: string,
          other: TableRef,
          otherColumn: string,
          side: 'from' | 'to',
        ) => {
          ;(index[`${tableRefKey(mine)}.${mineColumn}`] ??= []).push({
            relationId: relation.id,
            otherTable: other.table,
            otherColumn,
            otherLabel: labels[other.connectionId] ?? other.connectionId,
            side,
            myCard: side === 'from' ? relation.from_card : relation.to_card,
          })
        }
        push(from, relation.from_column, to, relation.to_column, 'from')
        push(to, relation.to_column, from, relation.from_column, 'to')
      }
      return index
    }),

    connectionLabels: computed(() => store.connectionNameById),
  }
  return cardState
}
