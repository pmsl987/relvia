/** Canvas coordinate model for relations: TableRef helpers shared by the
 *  relations store, the schema tree, and the relation views. Pure
 *  functions over the wire types from @/api/relation. */

import type { Cardinality, LookupEdge, Relation, RelationType } from '@/api/relation'

/** Mirror of the backend's DeriveType — display only, cards are the truth. */
export function deriveType(fromCard: Cardinality, toCard: Cardinality): RelationType {
  if (fromCard === toCard) return fromCard === '1' ? '1:1' : 'N:N'
  return '1:N'
}

/** A table's location: which connection and schema it lives in. */
export interface TableRef {
  connectionId: string
  schema: string
  table: string
}

/** Column metadata used by the authoring form and inference. */
export interface MetaColumn {
  name: string
  is_primary: boolean
}

export interface MetaTable {
  connectionId: string
  schema: string
  name: string
  columns: MetaColumn[]
}

/** Stable canvas card identity — composite, unambiguous across
 *  instances with same-named tables. Accepts a TableRef or a MetaTable
 *  (whose table field is called `name`). */
export function tableRefKey(ref: TableRef | MetaTable): string {
  const table = 'table' in ref ? ref.table : ref.name
  return `${ref.connectionId}:${ref.schema}.${table}`
}

/** The two endpoints of a relation as TableRefs — the single mapping
 *  site between wire fields and canvas refs. */
export function relationEndpoints(relation: Relation): [TableRef, TableRef] {
  return [
    {
      connectionId: relation.from_connection_id,
      schema: relation.from_schema,
      table: relation.from_table,
    },
    {
      connectionId: relation.to_connection_id,
      schema: relation.to_schema,
      table: relation.to_table,
    },
  ]
}

/** An FK edge's endpoints as TableRefs (implicitly N from, 1 to). */
export function lookupEndpointRefs(edge: LookupEdge): [TableRef, TableRef] {
  return [
    {
      connectionId: edge.from_connection_id,
      schema: edge.from_schema,
      table: edge.from_table,
    },
    {
      connectionId: edge.to_connection_id,
      schema: edge.to_schema,
      table: edge.to_table,
    },
  ]
}
