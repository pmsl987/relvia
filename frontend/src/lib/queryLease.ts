/** Query lease: the presence proof of user-initiated read queries.
 *  Every read query travels through a lease handle's run(); its
 *  query_id renews every tick while the owning component lives, and
 *  stops renewing the moment the component unmounts. The server
 *  cancels a read query whose renewals stop past the TTL. */

import { getCurrentInstance, onUnmounted } from 'vue'
import { LeaseRenewer } from '@/lib/queryLeaseRenewer'

// The renewal clock lives in a dedicated worker: main-thread timers
// are throttled for background tabs, and a query keeps running (and
// must keep renewing) while the user works elsewhere. A worker-less
// environment (tests) runs without a clock.
let worker: Worker | null = null

// One renewal set serves every component.
const renewer = new LeaseRenewer()

function ensureClock(): void {
  if (worker || typeof Worker === 'undefined') return
  worker = new Worker(new URL('./queryLeaseWorker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = () => {
    void renewer.tick()
  }
}

function register(queryId: string): void {
  renewer.track(queryId)
  ensureClock()
}

function release(queryId: string): void {
  renewer.release(queryId)
}

/** One lease per component instance: run() wraps a read query call,
 *  and every id it tracks stops renewing when the component unmounts.
 *  A caller without a component instance (lib-level runners) still
 *  releases ids when the call finishes. */
export interface QueryLease {
  run<T>(queryId: string, call: () => Promise<T>): Promise<T>
}

export function useQueryLease(): QueryLease {
  const owned = new Set<string>()
  if (getCurrentInstance()) {
    onUnmounted(() => {
      for (const id of owned) release(id)
      owned.clear()
    })
  }
  return {
    async run<T>(queryId: string, call: () => Promise<T>): Promise<T> {
      owned.add(queryId)
      register(queryId)
      try {
        return await call()
      } finally {
        owned.delete(queryId)
        release(queryId)
      }
    },
  }
}
