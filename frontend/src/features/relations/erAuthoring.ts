/**
 * Click-to-connect: click A (buttons appear immediately, cardinality
 * toggleable), click B → relation fires with A's current cardinality.
 * Editing existing relations goes through updateRelationCard, scoped to
 * one relation id so multi-relation columns stay unambiguous.
 */
import { ref } from 'vue'

/** A column's full location — instances can share table names. */
export interface AuthoringTarget {
  connectionId: string
  schema: string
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

function clickColumn(target: AuthoringTarget): void {
  if (!source.value) {
    source.value = { ...target, cardinality: '1' }
    return
  }
  if (
    source.value.connectionId === target.connectionId &&
    source.value.schema === target.schema &&
    source.value.table === target.table &&
    source.value.column === target.column
  ) {
    source.value = null
    return
  }
  const src = { ...source.value }
  connectHandler?.(src, source.value.cardinality, target)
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
