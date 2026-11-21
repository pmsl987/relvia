import { describe, expect, it } from 'vitest'
import { RpcError } from '@/api/rpc'
import { applyErrorParts } from './applyError'

function applyError(params: Record<string, unknown>): RpcError {
  return new RpcError('query.apply_failed', params, 'detail-x')
}

describe('applyErrorParts', () => {
  it('translates the FK-parent code and names the failing delete row', () => {
    const parts = applyErrorParts(
      applyError({ where: 'delete[1]', err_code: 1451, reason: 'Error 1451: …' }),
      { deletes: [{ key_values: [4] }, { key_values: [9] }] },
      'id',
    )
    expect(parts.key).toBe('errors.query.apply_delete_failed')
    expect(parts.params.pk).toBe('id=9')
    expect(parts.reasonKey).toBe('errors.query.fk_parent')
    expect(parts.params.reason).toBe('Error 1451: …')
  })

  it('translates FK-missing on updates', () => {
    const parts = applyErrorParts(
      applyError({ where: 'update[0]', err_code: 1452, reason: 'Error 1452: …' }),
      { updates: [{ key_values: [7] }] },
      'user_id',
    )
    expect(parts.key).toBe('errors.query.apply_update_failed')
    expect(parts.params.pk).toBe('user_id=7')
    expect(parts.reasonKey).toBe('errors.query.fk_missing')
  })

  it('translates duplicate key', () => {
    const parts = applyErrorParts(
      applyError({ where: 'update[0]', err_code: 1062, reason: 'Duplicate entry …' }),
      { updates: [{ key_values: [1] }] },
      'id',
    )
    expect(parts.reasonKey).toBe('errors.query.duplicate')
  })

  it('unknown codes keep the driver text', () => {
    const parts = applyErrorParts(
      applyError({ where: 'update[0]', err_code: 1406, reason: 'Data too long …' }),
      { updates: [{ key_values: [1] }] },
      'id',
    )
    expect(parts.reasonKey).toBeUndefined()
    expect(parts.params.reason).toBe('Data too long …')
    expect(parts.key).toBe('errors.query.apply_update_failed')
  })

  it('no where (commit/transaction failure) falls back to the generic message', () => {
    const parts = applyErrorParts(
      applyError({ reason: 'connection refused' }),
      { updates: [{ key_values: [1] }] },
      'id',
    )
    expect(parts.key).toBe('errors.query.apply_failed')
    expect(parts.params.reason).toBe('connection refused')
  })

  it('a keyless op (insert) names the row by its ordinal in the batch', () => {
    const parts = applyErrorParts(applyError({ where: 'insert[2]', reason: 'oops' }), {}, 'id')
    expect(parts.key).toBe('errors.query.apply_insert_failed')
    expect(parts.params.row).toBe(3)
  })

  it('insert ordinals map through the editor rows (empty rows skip the wire)', () => {
    const parts = applyErrorParts(
      applyError({ where: 'insert[0]', reason: 'oops' }),
      { insertOrdinals: [2, 3] },
      'id',
    )
    expect(parts.params.row).toBe(2)
  })
})
