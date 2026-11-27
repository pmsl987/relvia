import { RpcError } from '@/api/rpc'
import { i18n } from '@/lib/i18n'
import { applyErrorParts, type StagedChanges } from '@/lib/applyError'

/**
 * Translate a coded RPC error into a user-facing message.
 * Error codes map to nested locale keys (errors.<code>); unknown codes
 * fall back to the developer detail, then the raw code.
 */
export function rpcErrorMessage(error: RpcError): string {
  const { t, te } = i18n.global
  const key = `errors.${error.code}`
  if (te(key)) {
    return t(key, (error.params ?? {}) as Record<string, unknown>)
  }
  return error.detail || error.code
}

/** A cancellation the server confirmed carries its own code — true
 *  even when the local cancel flag missed it (an external cancel). */
export function isQueryCancelled(error: unknown): boolean {
  return error instanceof RpcError && error.code === 'query.cancelled'
}

/**
 * A plan refusal names its cause: the server codes the reason
 * (reason_code + column/type params) and the cause reads in the
 * user's language — a generic "the draft disagrees with the live
 * table" says nothing a person can act on. Unknown reason codes fall
 * back to the generic message.
 */
export function structurePlanErrorMessage(error: RpcError): string {
  const { t, te } = i18n.global
  const params = (error.params ?? {}) as Record<string, unknown>
  const reasonCode = String(params.reason_code ?? '')
  const scope = error.code === 'structure.plan_failed' ? 'failure' : 'conflict'
  const key = `errors.structure.${scope}.${reasonCode}`
  if (reasonCode && te(key)) {
    return t(key, params)
  }
  return rpcErrorMessage(error)
}

/**
 * An apply failure names its row: the statement index picks the
 * change-set row (by primary key); the reason is the driver's own
 * text, untranslated. Same fallback shape as rpcErrorMessage.
 */
export function applyErrorMessage(
  error: RpcError,
  changes: StagedChanges,
  pkColumns: string[],
): string {
  const { t, te } = i18n.global
  const parts = applyErrorParts(error, changes, pkColumns)
  if (te(parts.key)) return t(parts.key, parts.params)
  return error.detail || error.code
}
