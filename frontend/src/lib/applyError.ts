import type { RpcError } from '@/api/rpc'

/** The wire change-set rows an apply failure can point back at.
 *  `insertOrdinals` maps a wire insert index to the row the user
 *  sees (empty rows never enter the change set, so the two numberings
 *  drift; undefined falls back to the wire ordinal + 1). */
export type StagedChanges = {
  updates?: { key_values?: unknown[] }[]
  deletes?: { key_values?: unknown[] }[]
  insertOrdinals?: number[]
}

/** Server statement index ("update[2]") — the transaction's ordinal. */
const WHERE_RE = /^(update|delete|insert)\[(\d+)\]$/

/** High-frequency MySQL codes worth a human phrase; everything else
 *  echoes the driver text. */
const REASON_KEYS: Record<number, string> = {
  1451: 'errors.query.fk_parent',
  1452: 'errors.query.fk_missing',
  1062: 'errors.query.duplicate',
}

/** Pick the i18n key + params for an apply failure: the statement
 *  index names the row (by primary key), the MySQL code translates
 *  the reason. Pure — the caller renders. */
export function applyErrorParts(
  error: RpcError,
  changes: StagedChanges,
  pkColumn: string,
): { key: string; params: Record<string, unknown>; reasonKey?: string } {
  const raw = error.params ?? {}
  const reasonKey = REASON_KEYS[Number(raw.err_code)]
  const reason = String(raw.reason ?? error.detail ?? error.code)
  const where = typeof raw.where === 'string' ? WHERE_RE.exec(raw.where) : null
  if (!where) {
    return { key: 'errors.query.apply_failed', params: { reason }, reasonKey }
  }
  const [, op, index] = where
  // Inserts carry no key to point back at — the row's ordinal in the
  // staged batch is the address the user can act on (in the editor's
  // own numbering when the caller provides the mapping).
  if (op === 'insert') {
    return {
      key: 'errors.query.apply_insert_failed',
      params: { row: changes.insertOrdinals?.[Number(index)] ?? Number(index) + 1, reason },
      reasonKey,
    }
  }
  const rows = op === 'update' ? changes.updates : changes.deletes
  const pkValue = rows?.[Number(index)]?.key_values?.[0]
  return {
    key: `errors.query.apply_${op}_failed`,
    params: { pk: `${pkColumn}=${pkValue === undefined ? '—' : String(pkValue)}`, reason },
    reasonKey,
  }
}
