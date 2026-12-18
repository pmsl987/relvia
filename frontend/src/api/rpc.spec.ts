import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { RpcError, rpc } from './rpc'

// The IPC path imports this lazily; the mock satisfies the dynamic import.
vi.mock('@wailsio/runtime', () => ({
  Call: { ByName: vi.fn() },
}))

// The mocked module keeps its real types; the cast restores the mock API.
const mockedByName = (await import('@wailsio/runtime')).Call.ByName as unknown as Mock

/** A stand-in for the wails Call object: a promise with a cancel()
 *  that rejects it — the documented shape the timeout path relies on. */
function pendingCall(): Promise<unknown> & { cancel(): void } {
  let reject!: (reason: unknown) => void
  const promise = new Promise((_, rej) => (reject = rej))
  return Object.assign(promise, {
    cancel: () => reject(new Error('call cancelled')),
  })
}

describe('rpc IPC transport', () => {
  beforeEach(() => {
    mockedByName.mockReset()
    // The runner is node, not jsdom; hasWails() reads window._wails.
    vi.stubGlobal('window', { _wails: {} })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps a timed-out call to rpc.timeout, matching the HTTP channel', async () => {
    mockedByName.mockReturnValue(pendingCall())
    await expect(rpc('system.ping', {}, { timeoutMs: 10 })).rejects.toMatchObject({
      code: 'rpc.timeout',
    })
  })

  it('keeps a server-side error code when the call fails on its own', async () => {
    const failure = Object.assign(Promise.reject(
      new Error('wrapped', { cause: JSON.stringify({ code: 'conn.not_found' }) }),
    ), { cancel: () => {} })
    mockedByName.mockReturnValue(failure)
    await expect(rpc('connection.delete', { id: 'x' })).rejects.toBeInstanceOf(RpcError)
    await expect(rpc('connection.delete', { id: 'x' })).rejects.toMatchObject({
      code: 'conn.not_found',
    })
  })
})

describe('rpc HTTP transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps an aborted fetch to rpc.timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted.', 'AbortError')
      }),
    )
    await expect(rpc('system.ping', {}, { timeoutMs: 1000 })).rejects.toMatchObject({
      code: 'rpc.timeout',
    })
  })

  it('maps a non-JSON answer to rpc.unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON at position 0')
        },
      })),
    )
    await expect(rpc('system.ping')).rejects.toMatchObject({ code: 'rpc.unreachable' })
  })

  it('surfaces the server envelope error with its code, params, and detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        json: async () => ({
          ok: false,
          error: { code: 'query.cancelled', params: { reason: 'user stop' }, detail: 'step 2' },
        }),
      })),
    )
    await expect(rpc('query.cancel', { id: 'x' })).rejects.toMatchObject({
      code: 'query.cancelled',
      params: { reason: 'user stop' },
      detail: 'step 2',
    })
  })
})
