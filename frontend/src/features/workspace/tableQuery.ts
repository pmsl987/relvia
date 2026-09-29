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
}

export interface QueryParams {
  conn_id: string
  schema: string
  table: string
  filter?: unknown
  order?: { column: string; dir: 'asc' | 'desc' }[]
  page: Page
  query_id?: string
  include_total?: boolean
}

export function executeQuery(params: QueryParams): Promise<QueryResult> {
  return rpc<QueryResult>('query.exec', params)
}
