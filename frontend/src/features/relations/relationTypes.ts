/** Relation domain types — JSON keys match the backend (snake_case, spec-api). */

export type RelationType = '1:N' | '1:1' | 'N:N'

export type Cardinality = '1' | 'N'

/** Mirror of the backend's DeriveType — display only, cards are the truth. */
export function deriveType(fromCard: Cardinality, toCard: Cardinality): RelationType {
  if (fromCard === toCard) return fromCard === '1' ? '1:1' : 'N:N'
  return '1:N'
}

export interface Relation {
  id: string
  from_connection_id: string
  from_schema: string
  from_table: string
  from_column: string
  from_card: Cardinality
  to_connection_id: string
  to_schema: string
  to_table: string
  to_column: string
  to_card: Cardinality
  /** Display-only — the backend derives it from the endpoint cards. */
  type: RelationType
  name: string
  note: string
}

/** A table's location: which connection and schema it lives in. */
export interface TableRef {
  connectionId: string
  schema: string
  table: string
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

/** A declared FK edge, shown read-only alongside manual relations. */
export interface DeclaredFK {
  from_column: string
  to_schema: string
  to_table: string
  to_column: string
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
