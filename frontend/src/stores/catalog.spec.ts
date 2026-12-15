import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useCatalogStore } from './catalog'

const metadata = vi.hoisted(() => ({
  fetchSchemas: vi.fn(),
  fetchTableNames: vi.fn(),
}))

vi.mock('@/api/metadata', () => metadata)

/** The two failure modes worth guarding: a zero-name schema must read
 *  as loaded-empty (its tree row is a leaf, not a permanent chevron),
 *  and a dropped connection must leave nothing behind for the next
 *  reader — tree or palette. */
describe('the catalog store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('files the instance-wide name list per schema, empties included', () => {
    const catalog = useCatalogStore()
    catalog.setSchemas('c1', [{ name: 'shop' }, { name: 'audit' }])
    catalog.setTableNames('c1', [
      { schema: 'shop', name: 'orders', kind: 'table' },
      { schema: 'shop', name: 'orders_2023', kind: 'view' },
    ])
    expect(catalog.tablesBySchema['c1:shop']).toEqual([
      { schema: 'shop', name: 'orders', kind: 'table' },
      { schema: 'shop', name: 'orders_2023', kind: 'view' },
    ])
    // audit is known and loaded with zero names — not absent
    expect(catalog.tablesBySchema['c1:audit']).toEqual([])
    expect(catalog.namesOfConnection('c1')).toHaveLength(2)
    expect(catalog.entryComplete('c1')).toBe(true)
  })

  it('drops every entry of a connection, prefixed keys included', () => {
    const catalog = useCatalogStore()
    catalog.setSchemas('c1', [{ name: 'shop' }])
    catalog.setSchemas('c2', [{ name: 'archive' }])
    catalog.setTableNames('c1', [{ schema: 'shop', name: 'orders', kind: 'table' }])
    catalog.setTableNames('c2', [{ schema: 'archive', name: 'orders_2023', kind: 'view' }])
    catalog.dropConnection('c1')
    expect(catalog.schemasByConnection['c1']).toBeUndefined()
    expect(catalog.tablesBySchema['c1:shop']).toBeUndefined()
    expect(catalog.namesOfConnection('c1')).toEqual([])
    expect(catalog.tablesBySchema['c2:archive']).toEqual([
      { schema: 'archive', name: 'orders_2023', kind: 'view' },
    ])
  })
})

describe('catalog.load', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    metadata.fetchSchemas.mockReset()
    metadata.fetchTableNames.mockReset()
  })

  it('reports the two stages independently: a failed name list leaves an incomplete entry', async () => {
    metadata.fetchSchemas.mockResolvedValue([{ name: 'shop' }])
    metadata.fetchTableNames.mockRejectedValue(new Error('timeout'))
    const catalog = useCatalogStore()
    const result = await catalog.load('c1')
    expect(result).toMatchObject({ schemas: 'ok', names: 'failed' })
    expect(catalog.schemasByConnection['c1']).toEqual([{ name: 'shop' }])
    // schemas alone complete nothing — the next ensure pass must retry
    expect(catalog.entryComplete('c1')).toBe(false)
  })

  it('a drop mid-load swallows the landing results', async () => {
    let release!: (value: { name: string }[]) => void
    metadata.fetchSchemas.mockReturnValue(
      new Promise((resolve) => (release = resolve)),
    )
    metadata.fetchTableNames.mockResolvedValue([])
    const catalog = useCatalogStore()
    const pending = catalog.load('c1')
    catalog.dropConnection('c1')
    release([{ name: 'shop' }])
    await pending
    // the load started before the drop; its write must not resurrect
    expect(catalog.schemasByConnection['c1']).toBeUndefined()
  })

  it('concurrent callers share one in-flight load', async () => {
    metadata.fetchSchemas.mockResolvedValue([{ name: 'shop' }])
    metadata.fetchTableNames.mockResolvedValue([
      { schema: 'shop', name: 'orders', kind: 'table' },
    ])
    const catalog = useCatalogStore()
    const [a, b] = await Promise.all([catalog.load('c1'), catalog.load('c1')])
    expect(metadata.fetchSchemas).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
    expect(catalog.tablesBySchema['c1:shop']).toHaveLength(1)
  })
})
