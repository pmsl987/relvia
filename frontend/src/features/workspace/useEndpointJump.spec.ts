import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from '@/stores/workspace'
import { useEndpointJump } from './useEndpointJump'

vi.mock('@/stores/relations', () => ({
  useRelationsStore: () => ({
    columnPairs: [
      {
        left: { connectionId: 'c1', schema: 'app', table: 'orders', column: 'customer_id' },
        right: { connectionId: 'c1', schema: 'app', table: 'customers', column: 'id' },
      },
    ],
  }),
}))

// Node has no localStorage; actions persist to it.
const memory = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
})

const host = { connectionId: 'c1', schema: 'app', table: 'orders' }

describe('useEndpointJump', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('an empty string is a legal FK value and still injects the filter', () => {
    const jump = useEndpointJump(() => host)
    const [target] = jump.jumpTargets('customer_id', '')
    expect(target).toBeDefined()
    jump.openDialog(target!)
    jump.dialogOpenInTab()
    expect(useWorkspaceStore().tabFilters['c1:app.customers']).toBe(`id = ''`)
  })

  it('a NULL cell has no targets — no relation to follow', () => {
    const jump = useEndpointJump(() => host)
    expect(jump.jumpTargets('customer_id', null)).toEqual([])
  })

  it('a binary placeholder cell has no targets — the bytes cannot round-trip', () => {
    const jump = useEndpointJump(() => host)
    expect(jump.jumpTargets('customer_id', { binary: 4 })).toEqual([])
  })

  it('an unlinked column has no targets', () => {
    const jump = useEndpointJump(() => host)
    expect(jump.jumpTargets('amount', '5')).toEqual([])
  })
})
