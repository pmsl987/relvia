/** The renewal set and its tick: the testable core of the query
 *  lease. The set holds the in-flight query ids; one clock tick
 *  renews them once. */
import { renewQueries } from '@/api/query'

export class LeaseRenewer {
  private ids = new Set<string>()
  private renewing = false

  track(id: string): void {
    this.ids.add(id)
  }

  release(id: string): void {
    this.ids.delete(id)
  }

  /** One clock tick: renew the tracked ids once. Concurrent ticks
   *  collapse into the running renewal. */
  async tick(): Promise<void> {
    if (this.renewing || this.ids.size === 0) return
    this.renewing = true
    const ids = [...this.ids]
    try {
      await renewQueries(ids)
    } catch {
      // The next tick retries; the reaper's TTL tolerates consecutive
      // missed renewals.
    } finally {
      this.renewing = false
    }
  }
}
