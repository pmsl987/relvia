import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError, rpc } from '@/api/rpc'
import { applyChanges, execSql } from './query'
import { binaryLabel, isBinaryValue } from '@/lib/cellDisplay'

vi.mock('@/api/rpc', async (importOriginal) => ({
  // RpcError stays real — the timeout branch checks instanceof it.
  ...(await importOriginal<typeof import('@/api/rpc')>()),
  rpc: vi.fn(),
}))

const mockedRpc = vi.mocked(rpc)

describe('applyChanges wire call', () => {
  beforeEach(() => {
    mockedRpc.mockReset()
  })

  it('targets query.apply_changes and passes the payload verbatim', async () => {
    mockedRpc.mockResolvedValue({ updated_rows: 1, deleted_rows: 0, inserted_rows: 0 })
    const params = {
      conn_id: 'c',
      query_id: 'q1',
      schema: 's',
      table: 't',
      key_columns: ['id'],
      updates: [{ key_values: [1], sets: [{ column: 'name', value: 'x' }] }],
    }
    await applyChanges(params, { timeoutMs: 300_000 })

    const [method, payload, options] = mockedRpc.mock.calls[0]
    expect(method).toBe('query.apply_changes')
    expect(payload).toBe(params)
    expect(options).toEqual({ timeoutMs: 300_000 })
  })

  it('forwards rpc options when none are given', async () => {
    mockedRpc.mockResolvedValue({ updated_rows: 0, deleted_rows: 1, inserted_rows: 0 })
    await applyChanges({ conn_id: 'c', schema: 's', table: 't', key_columns: ['id'] })

    const [, , options] = mockedRpc.mock.calls[0]
    expect(options).toBeUndefined()
  })
})

describe('a timeout cancels the orphaned query', () => {
  beforeEach(() => {
    mockedRpc.mockReset()
  })

  it('fires query.cancel after rpc.timeout on a query_id call', async () => {
    mockedRpc.mockRejectedValueOnce(new RpcError('rpc.timeout'))
    mockedRpc.mockResolvedValueOnce({})
    await expect(execSql({ conn_id: 'c', sql: 'select 1', query_id: 'q9' })).rejects.toMatchObject(
      { code: 'rpc.timeout' },
    )
    // The cancel call rides its own short timeout (it must not sit in
    // the default 30-second lane).
    expect(mockedRpc).toHaveBeenLastCalledWith(
      'query.cancel',
      { query_id: 'q9' },
      { timeoutMs: 5000 },
    )
  })

  it('leaves other errors and id-less calls alone', async () => {
    mockedRpc.mockRejectedValueOnce(new RpcError('driver.query_failed'))
    await expect(
      execSql({ conn_id: 'c', sql: 'select 1', query_id: 'q9' }),
    ).rejects.toMatchObject({ code: 'driver.query_failed' })
    expect(mockedRpc).toHaveBeenCalledTimes(1)

    mockedRpc.mockRejectedValueOnce(new RpcError('rpc.timeout'))
    await expect(execSql({ conn_id: 'c', sql: 'select 1' })).rejects.toMatchObject({
      code: 'rpc.timeout',
    })
    expect(mockedRpc).toHaveBeenCalledTimes(2)
  })
})

describe('binary cell marker (spec-api §3)', () => {
  it('labels byte lengths in readable units', () => {
    expect(binaryLabel({ binary: 45 })).toBe('(binary 45 B)')
    expect(binaryLabel({ binary: 1500 })).toBe('(binary 1.5 KB)')
    expect(binaryLabel({ binary: 45 * 1024 * 1024 })).toBe('(binary 45 MB)')
  })

  it('recognizes only the marker shape', () => {
    expect(isBinaryValue({ binary: 3 })).toBe(true)
    expect(isBinaryValue(null)).toBe(false)
    expect(isBinaryValue('binary')).toBe(false)
    expect(isBinaryValue({ binary: '3' })).toBe(false)
  })
})
