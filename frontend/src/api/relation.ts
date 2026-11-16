/** Relation management API and wire types (mirror of the Go relation
 *  service). */

import { rpc } from '@/api/rpc'

export type RelationType = '1:N' | '1:1' | 'N:N'

export type Cardinality = '1' | 'N'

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

/** One edge of the unified set: a manual relation or a declared FK. */
export interface LookupEdge {
  source: 'manual' | 'fk'
  id?: string
  type?: RelationType
  name?: string
  from_card?: Cardinality
  to_card?: Cardinality
  from_connection_id: string
  from_schema: string
  from_table: string
  from_column: string
  to_connection_id: string
  to_schema: string
  to_table: string
  to_column: string
}

// ---- Relation CRUD ----

/** All relations — the canvas is global across connections. */
export function listRelations(): Promise<Relation[]> {
  return rpc<Relation[]>('relation.list', {})
}

export function saveRelation(relation: Relation): Promise<Relation> {
  return rpc<Relation>('relation.save', relation)
}

export function deleteRelation(id: string): Promise<unknown> {
  return rpc('relation.delete', { id })
}

// ---- Unified edge source (manual relations ∪ declared FKs) ----

/** Manual edges plus declared foreign keys; manual wins on pair
 *  collisions, unreachable connections contribute no FKs. */
export function lookupEdges(): Promise<LookupEdge[]> {
  return rpc<LookupEdge[]>('relation.lookup', {})
}

// ---- ER canvas layout (global, get/put combined) ----

interface LayoutResponse {
  positions: string
}

/** Load the saved card positions; returns null when no layout saved. */
export async function loadLayout(): Promise<Record<string, { x: number; y: number }> | null> {
  const response = await rpc<LayoutResponse>('relation.layout', {})
  if (!response.positions || response.positions === '{}') return null
  try {
    return JSON.parse(response.positions)
  } catch {
    return null
  }
}

/** Save card positions (debounced by the caller). */
export function saveLayout(
  positions: Record<string, { x: number; y: number }>,
): Promise<unknown> {
  return rpc('relation.layout', { positions: JSON.stringify(positions) })
}
