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
 * An apply failure names its row: the statement index picks the
 * change-set row (by primary key), the MySQL code translates the
 * reason. Same fallback shape as rpcErrorMessage.
 */
export function applyErrorMessage(
  error: RpcError,
  changes: StagedChanges,
  pkColumn: string,
): string {
  const { t, te } = i18n.global
  const parts = applyErrorParts(error, changes, pkColumn)
  const reason =
    parts.reasonKey && te(parts.reasonKey) ? t(parts.reasonKey) : String(parts.params.reason)
  if (te(parts.key)) return t(parts.key, { ...parts.params, reason })
  return error.detail || error.code
}
