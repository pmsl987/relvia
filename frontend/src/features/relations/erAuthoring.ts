/**
 * Click-to-connect authoring: both sides get [1]/[N] cardinality buttons.
 * Click A (toggleable), click B → relation fires immediately (non-blocking).
 * Clicking [1]/[N] on B fires with that cardinality instead of the default.
 */
import { ref } from 'vue'

export interface AuthoringTarget {
  table: string
  column: string
}

const source = ref<(AuthoringTarget & { cardinality: '1' | 'N' }) | null>(null)
const target = ref<AuthoringTarget | null>(null)

let connectHandler:
  | ((from: AuthoringTarget, fromCard: '1' | 'N', to: AuthoringTarget, toCard: '1' | 'N') => void)
  | null = null

export function onErConnect(
  handler: (from: AuthoringTarget, fromCard: '1' | 'N', to: AuthoringTarget, toCard: '1' | 'N') => void,
): void {
  connectHandler = handler
}

function clickColumn(table: string, column: string): void {
  if (target.value) return // already picking cardinality on target

  if (!source.value) {
    source.value = { table, column, cardinality: '1' }
    return
  }
  if (source.value.table === table && source.value.column === column) {
    source.value = null
    return
  }
  target.value = { table, column } // show buttons, wait for choice or auto-fire
}

function setSourceCardinality(card: '1' | 'N'): void {
  if (source.value) source.value.cardinality = card
}

/** Choose target cardinality → fire. */
function chooseTargetCardinality(card: '1' | 'N'): void {
  if (!source.value || !target.value) return
  const src = { table: source.value.table, column: source.value.column }
  connectHandler?.(src, source.value.cardinality, target.value, card)
  source.value = null
  target.value = null
}

/** Auto-fire with default (both sides "1") — call from a timer or blur. */
function autoCommit(): void {
  if (source.value && target.value) {
    chooseTargetCardinality('1')
  }
}

function cancel(): void {
  source.value = null
  target.value = null
}

export function useErAuthoring() {
  return { source, target, clickColumn, setSourceCardinality, chooseTargetCardinality, autoCommit, cancel }
}
