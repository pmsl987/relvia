/** Relation domain types (design-final shape; mock-backed until 1.7a backend lands). */

export type RelationType = '1:N' | '1:1' | 'N:N'

export const RELATION_TYPES: RelationType[] = ['1:N', '1:1', 'N:N']

export interface Relation {
  id: string
  connectionId: string
  fromSchema: string
  fromTable: string
  fromColumn: string
  toSchema: string
  toTable: string
  toColumn: string
  type: RelationType
  name: string
  note: string
}

/** A declared FK edge, shown read-only alongside manual relations. */
export interface DeclaredFK {
  fromColumn: string
  toSchema: string
  toTable: string
  toColumn: string
}

/** Column metadata used by the authoring form and inference. */
export interface MetaColumn {
  name: string
  isPrimary: boolean
}

export interface MetaTable {
  schema: string
  name: string
  columns: MetaColumn[]
}
