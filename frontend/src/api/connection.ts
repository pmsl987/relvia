/** Connection management API (mirror of the Go connection service). */

import { rpc } from '@/api/rpc'

export interface ConnConfig {
  id: string
  name: string
  driver: string
  host: string
  port: number
  user: string
  database: string
  params?: Record<string, string>
  /** User-marked read-only: the server rejects writes on the session. */
  readonly?: boolean
}

/** Form shape: like ConnConfig plus the password field (write-only).
 *  Port stays a string while editing; the api layer converts. */
export interface ConnectionForm {
  id: string
  name: string
  driver: string
  host: string
  port: string | number
  user: string
  password: string
  database: string
  readonly: boolean
}

export interface ConnectionTestResult {
  ok: boolean
  latency_ms: number
}

export async function listConnections(): Promise<ConnConfig[]> {
  // Defensive: an empty Go slice must arrive as [], never null.
  return (await rpc<ConnConfig[] | null>('connection.list')) ?? []
}

export function saveConnection(form: ConnectionForm): Promise<ConnConfig> {
  return rpc<ConnConfig>('connection.save', { ...form, port: Number(form.port) })
}

export function deleteConnection(id: string): Promise<unknown> {
  return rpc('connection.delete', { id })
}

export function closeConnection(id: string): Promise<unknown> {
  return rpc('connection.close', { id })
}

export function testConnection(id: string): Promise<ConnectionTestResult> {
  return rpc<ConnectionTestResult>('connection.test', { id })
}

/** Probe the form as filled in — no save needed. An empty password on
 *  an existing id resolves to the stored credential (server side). */
export function testConnectionForm(form: ConnectionForm): Promise<ConnectionTestResult> {
  return rpc<ConnectionTestResult>('connection.test_config', {
    ...form,
    port: Number(form.port),
  })
}
