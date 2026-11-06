import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from './workspace'

// Node has no localStorage; actions persist to it.
const memory = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
})

function seeded(...ids: string[]): string[] {
  const workspace = useWorkspaceStore()
  workspace.tabs = ids.map((id) => ({ id } as never))
  return ids
}

function order(): string[] {
  return useWorkspaceStore().tabs.map((tab) => tab.id)
}

// insert-before semantics: index is the slot in the ORIGINAL array the
// tab should end up before (the drag layer's contract) — moving right
// accounts for the removal shifting every later slot by one.
describe('moveTab', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('moves right past several tabs', () => {
    seeded('a', 'b', 'c', 'd')
    useWorkspaceStore().moveTab('a', 3)
    expect(order()).toEqual(['b', 'c', 'a', 'd'])
  })

  it('moves left past several tabs', () => {
    seeded('a', 'b', 'c', 'd')
    useWorkspaceStore().moveTab('c', 1)
    expect(order()).toEqual(['a', 'c', 'b', 'd'])
  })

  it('moves to the head and to the tail', () => {
    seeded('a', 'b', 'c', 'd')
    useWorkspaceStore().moveTab('c', 0)
    expect(order()).toEqual(['c', 'a', 'b', 'd'])
    useWorkspaceStore().moveTab('d', 4)
    expect(order()).toEqual(['c', 'a', 'b', 'd'])
  })

  it('does nothing for a one-slot move, the same slot, or an unknown id', () => {
    seeded('a', 'b')
    const workspace = useWorkspaceStore()
    workspace.moveTab('a', 1) // adjacent right = stays
    expect(order()).toEqual(['a', 'b'])
    workspace.moveTab('b', 1)
    expect(order()).toEqual(['a', 'b'])
    workspace.moveTab('ghost', 0)
    expect(order()).toEqual(['a', 'b'])
  })
})

// Batch close (close-others / close-to-the-right): one filter pass, the
// active tab falls back to the first survivor, injected filters go with
// their tabs, and every close bumps closeCount (the KeepAlive reshape).
describe('closeTabs', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('removes exactly the given ids and keeps the active tab', () => {
    seeded('a', 'b', 'c', 'd')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c')
    workspace.closeTabs(['a', 'd'])
    expect(order()).toEqual(['b', 'c'])
    expect(workspace.activeTabId).toBe('c')
  })

  it('falls back to the first survivor when the active tab closes', () => {
    seeded('a', 'b', 'c')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c')
    workspace.closeTabs(['b', 'c'])
    expect(order()).toEqual(['a'])
    expect(workspace.activeTabId).toBe('a')
  })

  it('drops the closed tabs injected filters and bumps closeCount once', () => {
    seeded('a', 'b')
    const workspace = useWorkspaceStore()
    workspace.setTabFilter('a', 'x=1')
    workspace.setTabFilter('b', 'y=2')
    workspace.closeTabs(['b'])
    expect(workspace.tabFilters).toEqual({ a: 'x=1' })
    expect(workspace.closeCount).toBe(1)
  })

  it('does nothing for an empty batch', () => {
    seeded('a')
    const workspace = useWorkspaceStore()
    workspace.activateTab('a')
    workspace.closeTabs([])
    expect(order()).toEqual(['a'])
    expect(workspace.closeCount).toBe(0)
  })
})
