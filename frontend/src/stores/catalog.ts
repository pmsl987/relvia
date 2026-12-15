/** The shared name catalog: per connection, the schema list and the
 *  instance-wide table-name list. One session cache, two readers — the
 *  schema tree renders it and the command palette searches it — so both
 *  faces read the same names with no second fetch path. Never
 *  persisted: the connection's refresh is the only invalidation exit
 *  (the open-loads-all contract), and the edit/delete/reset path drops
 *  the entry wholesale. */
import { defineStore } from 'pinia'
import { fetchSchemas, fetchTableNames, type Schema, type TableName } from '@/api/metadata'

/** The per-schema key format: `${connectionId}:${schema.name}`. Key
 *  presence is the loaded signal — an empty array is a loaded empty
 *  schema (its row reads as a leaf), distinct from never loaded. */
function schemaKey(connectionId: string, schemaName: string): string {
  return `${connectionId}:${schemaName}`
}

/** The two stages fail independently — a connection can be reachable
 *  with its name listing timing out. `schemasError` / `namesError` ride
 *  along for whichever stage failed; callers decide how each surfaces. */
export interface CatalogLoadResult {
  schemas: 'ok' | 'failed'
  names: 'ok' | 'failed'
  schemasError?: unknown
  namesError?: unknown
}

// Load bookkeeping lives outside the reactive state: an in-flight
// promise is not data, and the epoch is the drop guard — dropConnection
// bumps it, so a load whose awaits are still pending discards its
// results instead of resurrecting the entries the drop just removed.
const inFlightLoads = new Map<string, Promise<CatalogLoadResult>>()
const epochs = new Map<string, number>()

export const useCatalogStore = defineStore('catalog', {
  state: () => ({
    schemasByConnection: {} as Record<string, Schema[]>,
    tablesBySchema: {} as Record<string, TableName[]>,
  }),

  getters: {
    /** Every loaded name of one connection, flattened — the palette's
     *  corpus. The tree reads the per-schema shape instead. */
    namesOfConnection(state): (connectionId: string) => TableName[] {
      return (connectionId: string) => {
        const prefix = `${connectionId}:`
        const names: TableName[] = []
        for (const [key, tables] of Object.entries(state.tablesBySchema)) {
          if (key.startsWith(prefix)) names.push(...tables)
        }
        return names
      }
    },

    /** Whether every known schema of the connection holds its name
     *  list. A schemas-only load (the names fetch failed or has not
     *  run) is incomplete, so the next ensure pass retries it instead
     *  of skipping the connection forever. */
    entryComplete(state): (connectionId: string) => boolean {
      return (connectionId: string) => {
        const schemas = state.schemasByConnection[connectionId]
        if (!schemas) return false
        return schemas.every(
          (schema) => state.tablesBySchema[schemaKey(connectionId, schema.name)] !== undefined,
        )
      }
    },
  },

  actions: {
    setSchemas(connectionId: string, schemas: Schema[]): void {
      this.schemasByConnection[connectionId] = schemas
    },

    /** The one fetch path into the catalog, shared by the tree's open
     *  gesture and the palette's ensure pass: the schema list and the
     *  name list load together (the name fetch starts first), concurrent
     *  callers share the in-flight promise, and a drop mid-load swallows
     *  the writes. */
    load(connectionId: string): Promise<CatalogLoadResult> {
      const existing = inFlightLoads.get(connectionId)
      if (existing) return existing
      const epoch = epochs.get(connectionId) ?? 0
      const stale = () => (epochs.get(connectionId) ?? 0) !== epoch
      const run = (async (): Promise<CatalogLoadResult> => {
        const result: CatalogLoadResult = { schemas: 'failed', names: 'failed' }
        const namesPromise = fetchTableNames(connectionId)
        namesPromise.catch(() => {}) // judged at its own await below
        try {
          const schemas = await fetchSchemas(connectionId)
          if (stale()) return result
          this.setSchemas(connectionId, schemas)
          result.schemas = 'ok'
        } catch (error) {
          result.schemasError = error
          return result
        }
        try {
          const names = await namesPromise
          if (stale()) return { schemas: 'ok', names: 'failed' }
          this.setTableNames(connectionId, names)
          result.names = 'ok'
        } catch (error) {
          result.namesError = error
        }
        return result
      })().finally(() => {
        if (inFlightLoads.get(connectionId) === run) inFlightLoads.delete(connectionId)
      })
      inFlightLoads.set(connectionId, run)
      return run
    },

    /** File the instance-wide name list per schema, replacing whatever
     *  stood: refresh counts on the replacement, and a schema fetched
     *  on its own while the list was in flight holds the same names
     *  anyway — one source. Known schemas keep an entry even when the
     *  list has no names for them, so a zero-name schema reads as the
     *  leaf it is instead of looking never-loaded. */
    setTableNames(connectionId: string, names: TableName[]): void {
      const bySchema = new Map<string, TableName[]>()
      for (const entry of names) {
        let group = bySchema.get(entry.schema)
        if (!group) bySchema.set(entry.schema, (group = []))
        group.push(entry)
      }
      for (const schema of this.schemasByConnection[connectionId] ?? []) {
        this.tablesBySchema[schemaKey(connectionId, schema.name)] =
          bySchema.get(schema.name) ?? []
      }
    },

    /** Replace one schema's list — the per-schema fallback fetch and
     *  the schema menu's refresh land here. */
    setSchemaTables(connectionId: string, schemaName: string, tables: TableName[]): void {
      this.tablesBySchema[schemaKey(connectionId, schemaName)] = tables
    },

    /** Drop every entry of one connection — the delete/edit/close reset
     *  path; nothing may outlive the connection. The epoch bump retires
     *  any load still in flight. */
    dropConnection(connectionId: string): void {
      const prefix = `${connectionId}:`
      epochs.set(connectionId, (epochs.get(connectionId) ?? 0) + 1)
      inFlightLoads.delete(connectionId)
      delete this.schemasByConnection[connectionId]
      for (const key of Object.keys(this.tablesBySchema)) {
        if (key.startsWith(prefix)) delete this.tablesBySchema[key]
      }
    },
  },
})
