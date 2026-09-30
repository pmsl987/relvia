/** Relation domain types — JSON keys match the backend (snake_case, spec-api). */

export type RelationType = '1:N' | '1:1' | 'N:N'

export const RELATION_TYPES: RelationType[] = ['1:N', '1:1', 'N:N']

export interface Relation {
  id: string
  connection_id: string
  from_schema: string
  from_table: string
  from_column: string
  to_schema: string
  to_table: string
  to_column: string
  type: RelationType
  name: string
  note: string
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
  schema: string
  name: string
  columns: MetaColumn[]
}
