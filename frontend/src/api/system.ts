/** System information API (mirror of the Go system service). */

import { rpc } from '@/api/rpc'

export interface Pong {
  version: string
}

export interface MemoryStats {
  rss_bytes: number
  heap_bytes: number
}

export function ping(): Promise<Pong> {
  return rpc<Pong>('system.ping')
}

export function memory(): Promise<MemoryStats> {
  return rpc<MemoryStats>('system.memory')
}
