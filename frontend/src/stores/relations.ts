/**
 * Relations state — the single source of truth for the global ER canvas:
 * relations, the tables they touch (loaded lazily per endpoint via
 * schemaTree's memoized fetchers) and the canvas selection. The store
 * exposes load errors for the view to surface; save errors stay in the
 * view.
 *
 * Canvas selection model: an explicit selection (drag-drops, expansions,
 * hides; persisted per browser as TableRefs so a reload can re-fetch
 * their metadata) wins; without one, every table participating in a
 * relation is shown — no relations means an empty canvas by design.
 */
import { defineStore } from 'pinia'
import { listConnections, type ConnConfig } from '@/features/connections/connection'
import { fetchColumns } from '@/features/schema-tree/schemaTree'
import { listRelations } from '@/features/relations/relationApi'
import {
  relationEndpoints,
  tableRefKey,
  type MetaTable,
  type Relation,
  type TableRef,
} from '@/features/relations/relationTypes'

const SHOWN_KEY = 'kingfisher.relations.shown'

/** Persisted as refs (not keys): a reload must be able to re-fetch the
 *  selection's metadata, and keys cannot be parsed back reliably. */
function loadPersistedShown(): TableRef[] | null {
  try {
    const raw = localStorage.getItem(SHOWN_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { refs?: TableRef[] }
    return Array.isArray(parsed.refs) ? parsed.refs : null
  } catch {
    return null
  }
}

function persistShown(refs: TableRef[] | null): void {
  if (refs === null) localStorage.removeItem(SHOWN_KEY)
  else localStorage.setItem(SHOWN_KEY, JSON.stringify({ refs }))
}

export const useRelationsStore = defineStore('relations', {
  state: () => ({
    connections: [] as ConnConfig[],
    /** Tables known to the canvas (relation endpoints + user additions). */
    tables: [] as MetaTable[],
    relations: [] as Relation[],
    loading: true,
    /** Load failure of the last loadAll — surfaced by the view. */
    loadError: '',
    /** Tables whose metadata fetch failed (transient or stale — the view
     *  distinguishes them from stale relations). */
    failedKeys: [] as string[],
    /** Explicit canvas selection; null = relation-derived. */
    explicitShown: loadPersistedShown(),
    /** @internal in-flight ensureTables promises (singleflight). */
    pendingTables: {} as Record<string, Promise<void>>,
  }),

  getters: {
    tableByKey(state): Map<string, MetaTable> {
      return new Map(state.tables.map((table) => [tableRefKey(table), table]))
    },

    /** The selection as refs: explicit, or every relation endpoint. */
    shownRefs(state): TableRef[] {
      if (state.explicitShown) return state.explicitShown
      return state.relations.flatMap(relationEndpoints)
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

    shownTables(): MetaTable[] {
      const byKey = this.tableByKey
      return this.shownRefs
        .map((ref) => byKey.get(tableRefKey(ref)))
        .filter((table): table is MetaTable => table !== undefined)
    },
  },

  actions: {
    /** Boot the canvas: connections + relations + the metadata of every
     *  table the canvas may show (relation endpoints AND the persisted
     *  selection — a no-relation canvas still restores its cards). */
    async loadAll(): Promise<void> {
      this.loading = true
      this.loadError = ''
      try {
        const [connections, relations] = await Promise.all([listConnections(), listRelations()])
        this.connections = connections
        this.relations = relations
        // Drop persisted selections of deleted connections.
        if (this.explicitShown) {
          const known = new Set(connections.map((connection) => connection.id))
          this.explicitShown = this.explicitShown.filter((ref) => known.has(ref.connectionId))
        }
        await this.ensureTables([...relations.flatMap(relationEndpoints), ...(this.explicitShown ?? [])])
      } catch (error) {
        console.error('[relation] load failed:', error)
        this.loadError = String(error)
      } finally {
        this.loading = false
      }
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
            } catch (error) {
              console.error('[relation] table metadata failed:', ref.table, error)
              if (!this.failedKeys.includes(key)) this.failedKeys.push(key)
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
      persistShown(this.explicitShown)
    },

    hideTable(key: string): void {
      // Hiding from a derived selection materializes the explicit one.
      this.explicitShown = this.shownRefs.filter((ref) => tableRefKey(ref) !== key)
      persistShown(this.explicitShown)
    },

    /** Drop the explicit selection — back to the relation-derived default. */
    resetShown(): void {
      this.explicitShown = null
      persistShown(null)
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
