import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rpc } from '@/api/rpc'
import { saveConnection, testConnectionForm, type ConnConfig } from './connection'

vi.mock('@/api/rpc', () => ({
  rpc: vi.fn(),
}))

const mockedRpc = vi.mocked(rpc)

describe('testConnectionForm wire call', () => {
  beforeEach(() => {
    mockedRpc.mockReset()
  })

  it('targets connection.test_config and converts the form port to a number', async () => {
    mockedRpc.mockResolvedValue({ ok: true, latency_ms: 4 })
    await testConnectionForm({
      id: 'c1',
      name: 'Local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: '3306',
      user: 'root',
      password: '',
      database: 'shop',
      readonly: false,
    })

    const [method, payload] = mockedRpc.mock.calls[0]
    expect(method).toBe('connection.test_config')
    expect(payload).toEqual({
      id: 'c1',
      name: 'Local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: '',
      database: 'shop',
      readonly: false,
    })
  })
})

describe('saveConnection wire call', () => {
  beforeEach(() => {
    mockedRpc.mockReset()
  })

  it('targets connection.save, converts the port, and sends the empty password verbatim (the keep-stored-credential contract)', async () => {
    mockedRpc.mockResolvedValue({ id: 'c1' } as ConnConfig)
    await saveConnection({
      id: 'c1',
      name: 'Local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: '3306',
      user: 'root',
      password: '',
      database: 'shop',
      readonly: false,
    })

    const [method, payload] = mockedRpc.mock.calls[0]
    expect(method).toBe('connection.save')
    expect(payload).toEqual({
      id: 'c1',
      name: 'Local',
      driver: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: '',
      database: 'shop',
      readonly: false,
    })
  })
})
