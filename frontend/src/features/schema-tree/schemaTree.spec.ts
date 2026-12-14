import { describe, expect, it } from 'vitest'
import type { Schema, TableMeta } from '@/api/metadata'
import { buildSearchFilter } from './schemaTree'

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

describe('buildSearchFilter', () => {
  it('collects matching tables under their schema path', () => {
    const model = buildSearchFilter(connections, schemas, tables, /order/i)
    expect(model.get('c1')).toEqual([
      { schema: { name: 'shop' }, tables: [tables['c1:shop'][0], tables['c1:shop'][1]] },
    ])
    expect(model.get('c2')).toEqual([
      { schema: { name: 'archive' }, tables: [tables['c2:archive'][0]] },
    ])
  })

  it('keeps a schema whose own name matches even without matching tables', () => {
    const model = buildSearchFilter(connections, schemas, tables, /^audit$/)
    expect(model.get('c1')).toEqual([{ schema: { name: 'audit' }, tables: [] }])
  })

  it('never pulls a schema-hit whole table list — only name matches render', () => {
    const model = buildSearchFilter(connections, schemas, tables, /^shop$/)
    expect(model.get('c1')).toEqual([{ schema: { name: 'shop' }, tables: [] }])
  })

  it('excludes unopened connections by construction', () => {
    const model = buildSearchFilter([...connections, { id: 'c3' }], schemas, tables, /archive/)
    expect(model.has('c3')).toBe(false)
  })
})
