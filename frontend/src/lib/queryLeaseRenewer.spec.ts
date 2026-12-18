/** LeaseRenewer: one tick renews the tracked ids once; a released id
 *  drops out of the renewal; concurrent ticks collapse; an empty set
 *  stays silent. */
import { describe, expect, it, vi, beforeEach } from 'vitest'

const renewQueries = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({})))

vi.mock('@/api/query', () => ({
  renewQueries,
}))

import { LeaseRenewer } from '@/lib/queryLeaseRenewer'

describe('LeaseRenewer', () => {
  beforeEach(() => {
    renewQueries.mockClear()
  })

  it('renews the tracked ids on one tick', async () => {
    const renewer = new LeaseRenewer()
    renewer.track('q-a')
    renewer.track('q-b')
    await renewer.tick()
    expect(renewQueries).toHaveBeenCalledTimes(1)
    expect(renewQueries).toHaveBeenCalledWith(['q-a', 'q-b'])
  })

  it('stops renewing a released id', async () => {
    const renewer = new LeaseRenewer()
    renewer.track('q-a')
    renewer.release('q-a')
    await renewer.tick()
    expect(renewQueries).not.toHaveBeenCalled()
  })

  it('collapses concurrent ticks into the running renewal', async () => {
    const renewer = new LeaseRenewer()
    renewer.track('q-a')
    let resolveFirst: () => void = () => {}
    renewQueries.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        resolveFirst = resolve
      }),
    )
    const first = renewer.tick()
    await renewer.tick()
    resolveFirst()
    await first
    expect(renewQueries).toHaveBeenCalledTimes(1)
  })

  it('retries after a failed renewal', async () => {
    const renewer = new LeaseRenewer()
    renewer.track('q-a')
    renewQueries.mockRejectedValueOnce(new Error('rpc down'))
    await renewer.tick()
    await renewer.tick()
    expect(renewQueries).toHaveBeenCalledTimes(2)
    expect(renewQueries).toHaveBeenLastCalledWith(['q-a'])
  })
})
