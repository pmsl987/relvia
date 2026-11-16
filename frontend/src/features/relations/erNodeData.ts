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
import { useRelationsStore, type PinnedCard } from '@/stores/relations'
import { lookupEndpointRefs, relationEndpoints, tableRefKey, type TableRef } from '@/lib/relationModel'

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

/** Per-card INSPECT mode (show all columns temporarily); module-level,
 *  survives canvas re-renders. Normal mode shows the working set. */
export const erExpandedTables = reactive(new Set<string>())

/** Relation ids whose edges are highlighted (the hovered column row). */
export const erHoveredRelations = reactive(new Set<string>())

export function setHoveredRelations(ids: string[]): void {
  erHoveredRelations.clear()
  for (const id of ids) erHoveredRelations.add(id)
}

export interface DisplayColumn {
  name: string
  is_primary: boolean
  role: 'pk' | 'connected' | 'other'
}

/**
 * Working-set card: visible columns = PK ∪ relation endpoints ∪ pinned,
 * in schema order (stable — no reordering when connections change).
 * Inspect mode shows everything. The card starts minimal — the canvas is
 * a workbench of connections, not a structural browser (the tree is).
 */
export function visibleColumnsOf(
  table: { columns: { name: string; is_primary: boolean }[] },
  connectedColumns: string[],
  pinnedColumns: string[],
  inspect: boolean,
): DisplayColumn[] {
  const connected = new Set(connectedColumns)

  if (inspect) {
    return table.columns.map((column) => ({
      name: column.name,
      is_primary: column.is_primary,
      role: (column.is_primary ? 'pk' : connected.has(column.name) ? 'connected' : 'other') as DisplayColumn['role'],
    }))
  }

  const wanted = new Set([...connectedColumns, ...pinnedColumns])
  return table.columns
    .filter((column) => column.is_primary || wanted.has(column.name))
    .map((column) => ({
      name: column.name,
      is_primary: column.is_primary,
      role: (column.is_primary ? 'pk' : connected.has(column.name) ? 'connected' : 'other') as DisplayColumn['role'],
    }))
}

interface CardState {
  /** Composite node key → connected column names. */
  connectedColumnsByKey: ComputedRef<Record<string, string[]>>
  /** Composite node key → pinned card (working set). */
  pinnedColumnsByKey: ComputedRef<Record<string, PinnedCard>>
  /** Composite node key → set variants for O(1) row checks (tree). */
  connectedColumnSets: ComputedRef<Record<string, Set<string>>>
  pinnedColumnSets: ComputedRef<Record<string, Set<string>>>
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
      // Declared FK endpoints join the working set (their edges show too).
      for (const edge of store.fkEdges) {
        const [from, to] = lookupEndpointRefs(edge)
        note(from, edge.from_column)
        note(to, edge.to_column)
      }
      return map
    }),

    pinnedColumnsByKey: computed(() => store.pinnedColumns),

    connectedColumnSets: computed(() => {
      const sets: Record<string, Set<string>> = {}
      for (const [key, columns] of Object.entries(cardState!.connectedColumnsByKey.value)) {
        sets[key] = new Set(columns)
      }
      return sets
    }),

    pinnedColumnSets: computed(() => {
      const sets: Record<string, Set<string>> = {}
      for (const [key, card] of Object.entries(cardState!.pinnedColumnsByKey.value)) {
        sets[key] = new Set(card.columns)
      }
      return sets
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
