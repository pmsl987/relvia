/**
 * Relations state — the single source of truth for the global ER canvas:
 * relations, the tables they touch (loaded lazily per endpoint via the
 * memoized metadata fetchers) and the canvas selection. The store
 * exposes load errors for the view to surface; save errors stay in the
 * view.
 *
 * Canvas selection model: an explicit selection (drag-drops, expansions,
 * hides; persisted per browser as TableRefs so a reload can re-fetch
 * their metadata) wins; without one, every table participating in a
 * relation is shown — no relations means an empty canvas by design.
 */
import { defineStore } from 'pinia'
import { listConnections, type ConnConfig } from '@/api/connection'
import { fetchColumns } from '@/api/metadata'
import { listRelations, lookupEdges, type LookupEdge, type Relation } from '@/api/relation'
import { RpcError } from '@/api/rpc'
import { rpcErrorMessage } from '@/lib/errors'
import {
  lookupEndpointRefs,
  relationEndpoints,
  tableRefKey,
  type MetaTable,
  type TableRef,
} from '@/lib/relationModel'

/** One endpoint of a column pair: a fully qualified column. */
export interface ColumnEndpoint {
  connectionId: string
  schema: string
  table: string
  column: string
}

const SHOWN_KEY = 'kingfisher.relations.shown'

/** A pinned working-set entry: the card ref (so a reload can re-fetch
 *  metadata and deleted connections can be pruned) plus its columns. */
export interface PinnedCard {
  ref: TableRef
  columns: string[]
}

interface PersistedCanvas {
  refs?: TableRef[]
  pinned?: Record<string, PinnedCard | string[]>
}

/** Persisted as refs (not keys): a reload must be able to re-fetch the
 *  selection's metadata, and keys cannot be parsed back reliably.
 *  Legacy array-shaped pin values (pre-ref format) are dropped. */
function loadPersistedCanvas(): { refs: TableRef[] | null; pinned: Record<string, PinnedCard> } {
  try {
    const raw = localStorage.getItem(SHOWN_KEY)
    if (!raw) return { refs: null, pinned: {} }
    const parsed = JSON.parse(raw) as PersistedCanvas
    const pinned: Record<string, PinnedCard> = {}
    for (const [key, value] of Object.entries(parsed.pinned ?? {})) {
      if (Array.isArray(value)) continue // legacy format — dropped
      pinned[key] = value
    }
    return { refs: Array.isArray(parsed.refs) ? parsed.refs : null, pinned }
  } catch {
    return { refs: null, pinned: {} }
  }
}

function persistShown(refs: TableRef[] | null, pinned: Record<string, PinnedCard>): void {
  // Same guard as the workspace store: a failed write must not break
  // the caller's action; the in-memory canvas stands in.
  try {
    if (refs === null && Object.keys(pinned).length === 0) localStorage.removeItem(SHOWN_KEY)
    else localStorage.setItem(SHOWN_KEY, JSON.stringify({ refs, pinned }))
  } catch {
    // storage unavailable — the session state stands in
  }
}

/** Read once per store creation. */
const persisted = loadPersistedCanvas()

export const useRelationsStore = defineStore('relations', {
  state: () => ({
    connections: [] as ConnConfig[],
    /** Tables known to the canvas (relation endpoints + user additions). */
    tables: [] as MetaTable[],
    relations: [] as Relation[],
    /** Declared FK edges (manual duplicates suppressed backend-side). */
    fkEdges: [] as LookupEdge[],
    loading: true,
    /** Load failure of the last loadAll — surfaced by the view. */
    loadError: '',
    /** Tables whose metadata fetch failed (transient or stale — the view
     *  distinguishes them from stale relations). */
    failedKeys: [] as string[],
    /** The first metadata failure's message, for the view's notice. */
    failedMessage: '',
    /** Explicit canvas selection; null = relation-derived. */
    explicitShown: persisted.refs,
    /** Working set: pinned columns per card key (survive relation
     *  removal — pinning is intent, not an edge). */
    pinnedColumns: persisted.pinned,
    /** @internal in-flight ensureTables promises (singleflight). */
    pendingTables: {} as Record<string, Promise<void>>,
  }),

  getters: {
    tableByKey(state): Map<string, MetaTable> {
      return new Map(state.tables.map((table) => [tableRefKey(table), table]))
    },

    /** The selection as refs: explicit, or relation endpoints UNION the
     *  tables carrying pins (a pin shows its card without freezing the
     *  derived selection — deleting a relation still removes its tables
     *  unless a pin holds them). */
    shownRefs(state): TableRef[] {
      const byKey = new Map<string, TableRef>()
      for (const card of Object.values(state.pinnedColumns)) {
        byKey.set(tableRefKey(card.ref), card.ref)
      }
      if (state.explicitShown) {
        for (const ref of state.explicitShown) byKey.set(tableRefKey(ref), ref)
        return [...byKey.values()]
      }
      for (const ref of state.relations.flatMap(relationEndpoints)) {
        byKey.set(tableRefKey(ref), ref)
      }
      return [...byKey.values()]
    },

    /** Composite keys of the selection (tree markers). */
    shownKeys(): string[] {
      return this.shownRefs.map(tableRefKey)
    },

    /** Set variant for O(1) membership checks. */
    shownKeySet(): Set<string> {
      return new Set(this.shownKeys)
    },

    connectionNameById(state): Record<string, string> {
      return Object.fromEntries(state.connections.map((connection) => [connection.id, connection.name]))
    },

    /** Every edge (manual ∪ declared FK) as a column pair — the shared
     *  source for cross-table matching and navigation. */
    columnPairs(state): { left: ColumnEndpoint; right: ColumnEndpoint }[] {
      const pairs: { left: ColumnEndpoint; right: ColumnEndpoint }[] = []
      for (const relation of state.relations) {
        const [from, to] = relationEndpoints(relation)
        pairs.push({
          left: { ...from, column: relation.from_column },
          right: { ...to, column: relation.to_column },
        })
      }
      for (const edge of state.fkEdges) {
        const [from, to] = lookupEndpointRefs(edge)
        pairs.push({
          left: { ...from, column: edge.from_column },
          right: { ...to, column: edge.to_column },
        })
      }
      return pairs
    },

    shownTables(): MetaTable[] {
      const byKey = this.tableByKey
      return this.shownRefs
        .map((ref) => byKey.get(tableRefKey(ref)))
        .filter((table): table is MetaTable => table !== undefined)
    },

    /** Composite node key → the column names that are relation endpoints
     *  (manual ∪ declared FK) — one half of the working-set membership
     *  test shared by the canvas cards and the tree markers. */
    connectedColumnsByKey(state): Record<string, string[]> {
      const map: Record<string, string[]> = {}
      const note = (ref: TableRef, column: string) => {
        ;(map[tableRefKey(ref)] ??= []).push(column)
      }
      for (const relation of state.relations) {
        const [from, to] = relationEndpoints(relation)
        note(from, relation.from_column)
        note(to, relation.to_column)
      }
      for (const edge of state.fkEdges) {
        const [from, to] = lookupEndpointRefs(edge)
        note(from, edge.from_column)
        note(to, edge.to_column)
      }
      return map
    },

    /** Set variants for O(1) membership checks. */
    connectedColumnSets(): Record<string, Set<string>> {
      const sets: Record<string, Set<string>> = {}
      for (const [key, columns] of Object.entries(this.connectedColumnsByKey)) {
        sets[key] = new Set(columns)
      }
      return sets
    },

    pinnedColumnSets(state): Record<string, Set<string>> {
      const sets: Record<string, Set<string>> = {}
      for (const [key, card] of Object.entries(state.pinnedColumns)) {
        sets[key] = new Set(card.columns)
      }
      return sets
    },
  },

  actions: {
    persistCanvas(): void {
      persistShown(this.explicitShown, this.pinnedColumns)
    },

    /** Boot the canvas: connections + relations + the metadata of every
     *  table the canvas may show (relation endpoints AND the persisted
     *  selection — a no-relation canvas still restores its cards). */
    async loadAll(): Promise<void> {
      this.loading = true
      this.loadError = ''
      try {
        await this.loadEdges()
        // Drop persisted selections and pins of deleted connections.
        const knownConnections = new Set(this.connections.map((connection) => connection.id))
        if (this.explicitShown) {
          this.explicitShown = this.explicitShown.filter((ref) => knownConnections.has(ref.connectionId))
        }
        for (const [key, card] of Object.entries(this.pinnedColumns)) {
          if (!knownConnections.has(card.ref.connectionId)) delete this.pinnedColumns[key]
        }
        await this.ensureTables([
          ...this.relations.flatMap(relationEndpoints),
          ...(this.explicitShown ?? []),
          ...Object.values(this.pinnedColumns).map((card) => card.ref),
        ])
      } catch (error) {
        console.error('[relation] load failed:', error)
        this.loadError =
          error instanceof RpcError ? rpcErrorMessage(error) : String(error)
      } finally {
        this.loading = false
      }
    },

    /** Relations + declared FKs only (no table metadata) — enough for
     *  cross-table matching in the workspace; cheap to call at startup. */
    async loadEdges(): Promise<void> {
      const [connections, relations, edges] = await Promise.all([
        listConnections(),
        listRelations(),
        lookupEdges(),
      ])
      this.connections = connections
      this.relations = relations
      this.fkEdges = edges.filter((edge) => edge.source === 'fk')
    },

    async loadRelations(): Promise<void> {
      try {
        this.relations = await listRelations()
      } catch (error) {
        console.error('[relation] list failed:', error)
      }
    },

    /** Load column metadata for tables not yet known. In-flight loads are
     *  shared (singleflight) so concurrent callers cannot double-push.
     *  Failures are recorded, not thrown — the view tells transient load
     *  failures apart from genuinely stale endpoints. */
    async ensureTables(refs: TableRef[]): Promise<void> {
      await Promise.all(
        [...new Map(refs.map((ref) => [tableRefKey(ref), ref]))].map(([key, ref]) => {
          const existing = this.pendingTables[key]
          if (existing) return existing
          const load = (async () => {
            if (this.tableByKey.has(key)) return
            try {
              const columns = await fetchColumns(ref.connectionId, ref.schema, ref.table)
              this.tables.push({ ...ref, name: ref.table, columns })
              this.failedKeys = this.failedKeys.filter((failed) => failed !== key)
              if (this.failedKeys.length === 0) this.failedMessage = ''
            } catch (error) {
              console.error('[relation] table metadata failed:', ref.table, error)
              if (!this.failedKeys.includes(key)) this.failedKeys.push(key)
              if (!this.failedMessage) {
                this.failedMessage =
                  error instanceof RpcError ? rpcErrorMessage(error) : String(error)
              }
            } finally {
              delete this.pendingTables[key]
            }
          })()
          this.pendingTables[key] = load
          return load
        }),
      )
    },

    /** Show tables (after ensuring their metadata); the explicit selection
     *  is derived from the current shown refs and persisted. */
    async addTables(refs: TableRef[]): Promise<void> {
      if (refs.length === 0) return
      await this.ensureTables(refs)
      const byKey = new Map(this.shownRefs.map((ref) => [tableRefKey(ref), ref]))
      for (const ref of refs) byKey.set(tableRefKey(ref), ref)
      this.explicitShown = [...byKey.values()]
      this.persistCanvas()
    },

    /** Pin columns onto their cards (drag from the tree, row menu). The
     *  derived selection model is untouched — a pin shows its card via
     *  the shownRefs union, never by freezing the current endpoints into
     *  an explicit list. An explicit selection only absorbs the pinned
     *  table itself. */
    async pinColumns(items: { ref: TableRef; columns: string[] }[]): Promise<void> {
      if (items.length === 0) return
      await this.ensureTables(items.map((item) => item.ref))
      if (this.explicitShown) {
        const byKey = new Map(this.explicitShown.map((ref) => [tableRefKey(ref), ref]))
        for (const item of items) byKey.set(tableRefKey(item.ref), item.ref)
        this.explicitShown = [...byKey.values()]
      }
      for (const { ref, columns } of items) {
        const key = tableRefKey(ref)
        const card = this.pinnedColumns[key] ?? { ref, columns: [] }
        card.columns = [...new Set([...card.columns, ...columns])]
        this.pinnedColumns[key] = card
      }
      this.persistCanvas()
    },

    /** Remove a column from the working set (stays visible while an edge
     *  touches it — connected columns live with their edges). */
    unpinColumn(ref: TableRef, column: string): void {
      const key = tableRefKey(ref)
      const card = this.pinnedColumns[key]
      if (!card) return
      card.columns = card.columns.filter((pinned) => pinned !== column)
      if (card.columns.length === 0) delete this.pinnedColumns[key]
      this.persistCanvas()
    },

    hideTable(key: string): void {
      // Hiding from a derived selection materializes the explicit one.
      this.explicitShown = this.shownRefs.filter((ref) => tableRefKey(ref) !== key)
      this.persistCanvas()
    },

    /** Drop the explicit selection — back to the relation-derived default. */
    resetShown(): void {
      this.explicitShown = null
      this.persistCanvas()
    },

    upsertRelation(relation: Relation): void {
      const index = this.relations.findIndex((item) => item.id === relation.id)
      if (index >= 0) this.relations.splice(index, 1, relation)
      else this.relations.push(relation)
    },

    removeRelation(id: string): void {
      this.relations = this.relations.filter((relation) => relation.id !== id)
    },
  },
})
