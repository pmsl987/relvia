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

/** The one display text for any caught error: a coded RPC error reads
 *  through the locale map, a native Error keeps its own message,
 *  anything else renders its string form. The catch sites' shared
 *  front door — the inline chains spelled two ways and had already
 *  drifted. */
export function errorMessage(error: unknown): string {
  if (error instanceof RpcError) return rpcErrorMessage(error)
  if (error instanceof Error) return error.message
  return String(error)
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
 * back to the generic message. A refusal the tab mapper can place
 * leads with that tab's name — the refusal may have been staged on a
 * tab the reader has since left.
 */
export function structurePlanErrorMessage(error: RpcError): string {
  const { t, te } = i18n.global
  const params = (error.params ?? {}) as Record<string, unknown>
  const reasonCode = String(params.reason_code ?? '')
  const scope = error.code === 'structure.plan_failed' ? 'failure' : 'conflict'
  const key = `errors.structure.${scope}.${reasonCode}`
  const message = reasonCode && te(key) ? t(key, params) : rpcErrorMessage(error)
  const tab = structurePlanErrorTab(error)
  return tab ? `${t(`structure.tabs.${tab}`)} · ${message}` : message
}

/** The structure editor's tab keys — the page's tab strip renders the
 *  same set. */
export type StructureErrorTab = 'fields' | 'indexes' | 'foreignKeys' | 'checks' | 'triggers' | 'options'

/** The reason code's own domain prefix places most refusals. Order
 *  matters: the domain prefixes (index_*, check_*, …) read before the
 *  generic column-domain ones (name_*, origin_*), which would
 *  otherwise swallow them. */
const planErrorTabsByPrefix: Array<[prefix: string, tab: StructureErrorTab]> = [
  ['index', 'indexes'],
  ['reference', 'foreignKeys'],
  ['constraint', 'foreignKeys'],
  ['check', 'checks'],
  ['trigger', 'triggers'],
  ['type', 'fields'],
  ['modifier', 'fields'],
  ['name', 'fields'],
  ['origin', 'fields'],
  ['rename_collision', 'fields'],
  ['pk_auto_increment', 'fields'],
]

/** The codes the prefixes cannot place: the table-option family (a
 *  table_* prefix would also catch the snapshot-level table_missing)
 *  and the foreign key's action code. */
const planErrorTabByCode: Record<string, StructureErrorTab> = {
  engine_unsupported: 'options',
  table_auto_increment_invalid: 'options',
  table_collation_mismatch: 'options',
  table_option_word_invalid: 'options',
  action_invalid: 'foreignKeys',
}

/** Which tab a plan refusal came from — the tab strip's error dot and
 *  the message's leading tab label read this. Snapshot-level codes
 *  (table_missing, not_base_table) and anything unknown stay
 *  unattributed: a refusal that cannot name its tab shows its message
 *  bare, never on a guessed tab. */
export function structurePlanErrorTab(error: RpcError): StructureErrorTab | null {
  const params = (error.params ?? {}) as Record<string, unknown>
  const reasonCode = String(params.reason_code ?? '')
  // The shared value_invalid gate spans three domains; its params
  // carry the only reliable marker (the check gate names its field,
  // the index gate its index, the column gates their column).
  if (reasonCode === 'value_invalid') {
    if (params.field === 'check_expression') return 'checks'
    if ('index' in params) return 'indexes'
    if ('column' in params) return 'fields'
    return null
  }
  const byCode = planErrorTabByCode[reasonCode]
  if (byCode) return byCode
  for (const [prefix, tab] of planErrorTabsByPrefix) {
    if (reasonCode.startsWith(prefix)) return tab
  }
  return null
}
