/** Typed query API and shared wire types (spec-api). */

import { rpc } from '@/api/rpc'

export interface ResultColumn {
  name: string
  type: string
  nullable: boolean
}

export interface Page {
  offset: number
  limit: number
}

export interface QueryResult {
  columns: ResultColumn[]
  rows: unknown[][]
  total?: number
  page: Page
  elapsed_ms: number
  /** The exact statement the server executed. */
  sql?: string
}

export interface Cursor {
  columns: string[]
  values: unknown[]
}

export interface QueryParams {
  conn_id: string
  schema: string
  table: string
  /** Raw WHERE text, spliced verbatim server-side. */
  where?: string
  filter?: unknown
  order?: { column: string; dir: 'asc' | 'desc' }[]
  /** Keyset position: continues after the last delivered row. */
  cursor?: Cursor
  page: Page
  query_id?: string
  include_total?: boolean
}

export function executeQuery(params: QueryParams): Promise<QueryResult> {
  return rpc<QueryResult>('query.exec', params)
}

/** Abort an in-flight query (no-op when it already finished). */
export function cancelQuery(queryId: string): Promise<unknown> {
  return rpc('query.cancel', { query_id: queryId })
}
