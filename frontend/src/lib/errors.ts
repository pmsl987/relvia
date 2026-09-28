import type { RpcError } from '@/api/rpc'
import { i18n } from '@/lib/i18n'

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
