import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useWorkspaceStore } from './workspace'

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
