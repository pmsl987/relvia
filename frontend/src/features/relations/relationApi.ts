/** Real RPC API for relation management + the global ER canvas layout. */
import { rpc } from '@/api/rpc'
import type { LookupEdge, Relation } from './relationTypes'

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
