import { describe, expect, it } from 'vitest'
import type { Schema, TableMeta } from '@/api/metadata'
import { searchHits } from './schemaTree'

const connections = [{ id: 'c1' }, { id: 'c2' }]

const schemas: Record<string, Schema[]> = {
  c1: [{ name: 'shop' }, { name: 'audit' }],
  c2: [{ name: 'archive' }],
}

const tables: Record<string, TableMeta[]> = {
  'c1:shop': [
    { schema: 'shop', name: 'orders', kind: 'table', rows_est: 0 },
    { schema: 'shop', name: 'order_items', kind: 'table', rows_est: 0 },
  ],
  'c1:audit': [],
  'c2:archive': [{ schema: 'archive', name: 'orders_2023', kind: 'view', rows_est: 0 }],
}

describe('searchHits', () => {
  it('collects schema and table hits under an opened connection', () => {
    const hits = searchHits(connections, schemas, tables, /order/i)
    expect(hits).toEqual([
      { connectionId: 'c1', schema: 'shop', table: 'orders' },
      { connectionId: 'c1', schema: 'shop', table: 'order_items' },
      { connectionId: 'c2', schema: 'archive', table: 'orders_2023' },
    ])
  })

  it('matches a schema with no tables of its own', () => {
    const hits = searchHits(connections, schemas, tables, /^audit$/)
    expect(hits).toEqual([{ connectionId: 'c1', schema: 'audit' }])
  })

  it('keeps hits inside collapsed branches', () => {
    // Expansion is a view concern the helper never sees; c2 stays
    // unexpanded in the tree yet its loaded names must match.
    const hits = searchHits(connections, schemas, tables, /2023/)
    expect(hits).toEqual([{ connectionId: 'c2', schema: 'archive', table: 'orders_2023' }])
  })

  it('excludes unopened connections by construction', () => {
    // c3 was never opened: no schema list, no name list — nothing to
    // match, so a miss over opened connections is a miss on the server.
    const hits = searchHits([...connections, { id: 'c3' }], schemas, tables, /archive/)
    expect(hits).toEqual([{ connectionId: 'c2', schema: 'archive' }])
  })
})
