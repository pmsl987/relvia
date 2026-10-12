/**
 * Click-to-connect: click A (buttons appear immediately, cardinality
 * toggleable), click B → relation fires with A's current cardinality.
 * Editing existing relations goes through updateRelationCard, scoped to
 * one relation id so multi-relation columns stay unambiguous.
 */
import { ref } from 'vue'

export interface AuthoringTarget {
  table: string
  column: string
}

const source = ref<(AuthoringTarget & { cardinality: '1' | 'N' }) | null>(null)

let connectHandler:
  | ((from: AuthoringTarget, fromCard: '1' | 'N', to: AuthoringTarget) => void)
  | null = null
let updateHandler: ((relationId: string, side: 'from' | 'to', card: '1' | 'N') => void) | null =
  null

export function onErConnect(
  handler: (from: AuthoringTarget, fromCard: '1' | 'N', to: AuthoringTarget) => void,
): void {
  connectHandler = handler
}

export function onErUpdate(
  handler: (relationId: string, side: 'from' | 'to', card: '1' | 'N') => void,
): void {
  updateHandler = handler
}

function clickColumn(table: string, column: string): void {
  if (!source.value) {
    source.value = { table, column, cardinality: '1' }
    return
  }
  if (source.value.table === table && source.value.column === column) {
    source.value = null
    return
  }
  const src = { table: source.value.table, column: source.value.column }
  connectHandler?.(src, source.value.cardinality, { table, column })
  source.value = null
}

function setSourceCardinality(card: '1' | 'N'): void {
  if (source.value) source.value.cardinality = card
}

function updateRelationCard(relationId: string, side: 'from' | 'to', card: '1' | 'N'): void {
  updateHandler?.(relationId, side, card)
}

function cancel(): void {
  source.value = null
}

export function useErAuthoring() {
  return {
    source,
    clickColumn,
    setSourceCardinality,
    updateRelationCard,
    cancel,
  }
}
