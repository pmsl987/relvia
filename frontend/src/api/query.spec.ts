import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rpc } from '@/api/rpc'
import { applyChanges, binaryLabel, isBinaryValue } from './query'

vi.mock('@/api/rpc', () => ({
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
