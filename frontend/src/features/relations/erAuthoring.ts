/**
 * Click-to-connect authoring state, shared between the ER canvas node
 * component (rendered by X6 outside the Vue tree) and the relations
 * view. Module-scope singleton: one authoring gesture at a time.
 */
import { ref } from 'vue'

export interface AuthoringTarget {
  table: string
  column: string
}

const source = ref<AuthoringTarget | null>(null)
let connectHandler: ((from: AuthoringTarget, to: AuthoringTarget) => void) | null = null

/** The view registers how a completed gesture lands a relation. */
export function onErConnect(handler: (from: AuthoringTarget, to: AuthoringTarget) => void): void {
  connectHandler = handler
}

/** Click a column: start, complete, or restart the gesture. */
function clickColumn(table: string, column: string): void {
  if (!source.value) {
    source.value = { table, column }
    return
  }
  if (source.value.table === table && source.value.column === column) {
    source.value = null // same column: cancel
    return
  }
  connectHandler?.(source.value, { table, column })
  source.value = null
}

function cancel(): void {
  source.value = null
}

export function useErAuthoring() {
  return { source, clickColumn, cancel }
}
