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

/**
 * The type is undirected — it only encodes which sides are 1/N, not an
 * orientation. "1:N" means the from side is N, the to side is 1.
 */
export function sideCardinality(type: RelationType, side: 'from' | 'to'): '1' | 'N' {
  switch (type) {
    case '1:1':
      return '1'
    case 'N:N':
      return 'N'
    default:
      return side === 'from' ? 'N' : '1'
  }
}

export function relationTypeOf(fromCard: '1' | 'N', toCard: '1' | 'N'): RelationType {
  if (fromCard === toCard) return fromCard === '1' ? '1:1' : 'N:N'
  return '1:N'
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
