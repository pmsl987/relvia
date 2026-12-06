import { RpcError } from '@/api/rpc'
import { i18n } from '@/lib/i18n'

/**
 * Translate a coded RPC error into a user-facing message.
 * Error codes map to nested locale keys (errors.<code>); codes whose
 * text is the server's own (driver.dial_failed, driver.query_failed)
 * carry no key — their raw detail renders as-is. Unknown codes fall
 * back to the detail, then the raw code.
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
 * user's language — a generic "the draft disagrees with the current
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
