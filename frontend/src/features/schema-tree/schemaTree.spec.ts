import { describe, expect, it } from 'vitest'
import type { Schema, TableMeta } from '@/api/metadata'
import { buildSearchFilter, scrollForIndex, visibleRowRange } from './schemaTree'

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

describe('visibleRowRange', () => {
  it('covers the viewport padded by overscan, end exclusive', () => {
    // rows 2..6 sit in view; 2 overscan rows each side
    expect(visibleRowRange(48, 120, 100, 24, 2)).toEqual({ start: 0, end: 9 })
    // a bottom-edge crossing pulls the next row in (ceil)
    expect(visibleRowRange(60, 120, 100, 24, 2)).toEqual({ start: 0, end: 10 })
  })

  it('stays honest on degenerate input: no rows, no viewport', () => {
    expect(visibleRowRange(0, 120, 0, 24, 2)).toEqual({ start: 0, end: 0 })
    // first mount before layout gives the container a height
    expect(visibleRowRange(0, 0, 3, 24, 0)).toEqual({ start: 0, end: 0 })
  })
})

describe('scrollForIndex', () => {
  it('nearest leaves a fully visible row, pulls edges into view', () => {
    expect(scrollForIndex(2, 48, 120, 24, 'nearest')).toBe(48)
    expect(scrollForIndex(0, 96, 120, 24, 'nearest')).toBe(0)
    expect(scrollForIndex(9, 48, 120, 24, 'nearest')).toBe(120)
  })

  it('center centers the row and clamps at the top', () => {
    expect(scrollForIndex(5, 48, 120, 24, 'center')).toBe(72)
    expect(scrollForIndex(0, 48, 120, 24, 'center')).toBe(0)
  })
})
