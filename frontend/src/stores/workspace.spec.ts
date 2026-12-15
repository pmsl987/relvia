import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { listConnections } from '@/api/connection'
import { useWorkspaceStore } from './workspace'

vi.mock('@/api/connection', () => ({ listConnections: vi.fn() }))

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

describe('closeConnectionWorkspace', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  it('closes only that connection tabs, preserves canvas and other connections, and clears stale dock context', () => {
    const workspace = useWorkspaceStore()
    workspace.openTable('c1', 'shop', 'orders')
    workspace.openQuery('c1', 'shop')
    workspace.openStructure('c1', 'shop', 'orders')
    workspace.openTable('c2', 'billing', 'invoices')
    workspace.openCanvas()
    workspace.openDock({ connectionId: 'c1', schema: 'shop', table: 'orders' })
    workspace.navigationStack = ['c1:shop.orders', 'c2:billing.invoices']
    workspace.previewEdit = {
      tabId: 'c1:shop.orders',
      row: 0,
      column: 'id',
      text: '1',
      seq: 1,
    }
    workspace.bumpStructureApplied({ connectionId: 'c1', schema: 'shop', table: 'orders' })

    expect(workspace.connectionTabIds('c1')).toHaveLength(3)
    workspace.closeConnectionWorkspace('c1')

    expect(workspace.connectionTabIds('c1')).toEqual([])
    expect(workspace.tabs.map((tab) => tab.id)).toEqual(['c2:billing.invoices', 'canvas'])
    expect(workspace.navigationStack).toEqual(['c2:billing.invoices'])
    expect(workspace.previewEdit).toBeNull()
    expect(workspace.structureApplied).toBeNull()
    // Active tab was canvas (no table context), so stale c1 dock context clears to null.
    expect(workspace.dockContext).toBeNull()
  })

  it('clears dock context even when no tabs of that connection were open', () => {
    const workspace = useWorkspaceStore()
    workspace.openDock({ connectionId: 'c1', schema: 'shop', table: 'orders' })
    workspace.closeConnectionWorkspace('c1')
    expect(workspace.dockContext).toBeNull()
  })
})

// The right dock inspects one captured object. Contract: an explicit
// context wins (tree inspection), else the active table or structure
// tab; while open, the context follows table and structure tab switches
// (including the close-fallback paths that bypass activateTab) and
// ignores other tab kinds; closing keeps the context for the session.
describe('dock context', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  function tableTabs(...names: string[]): void {
    const workspace = useWorkspaceStore()
    workspace.tabs = names.map((name) => ({
      kind: 'table',
      id: `c1:s.${name}`,
      connectionId: 'c1',
      schema: 's',
      table: name,
    }))
  }

  it('openDock captures the active table tab when called without a context', () => {
    tableTabs('a', 'b')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock()
    expect(workspace.dockOpen).toBe(true)
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'a' })
  })

  it('an explicit context wins over the active tab', () => {
    tableTabs('a')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock({ connectionId: 'c2', schema: 's', table: 'remote' })
    expect(workspace.dockContext).toEqual({ connectionId: 'c2', schema: 's', table: 'remote' })
  })

  it('opens contextless when no table tab exists', () => {
    const workspace = useWorkspaceStore()
    workspace.openDock()
    expect(workspace.dockOpen).toBe(true)
    expect(workspace.dockContext).toBeNull()
  })

  it('follows table-tab switches while open, but not query tabs', () => {
    tableTabs('a', 'b')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock()
    workspace.activateTab('c1:s.b')
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'b' })
    workspace.tabs.push({ kind: 'query', id: 'q', sequence: 1, connectionId: 'c1', schema: 's' })
    workspace.activateTab('q')
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'b' })
  })

  it('follows the close fallback path that bypasses activateTab', () => {
    tableTabs('a', 'b')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock()
    workspace.closeTab('c1:s.a')
    expect(workspace.activeTabId).toBe('c1:s.b')
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'b' })
  })

  it('keeps the context through close and reopen within the session', () => {
    tableTabs('a')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock()
    workspace.tabs.push({ kind: 'query', id: 'q', sequence: 1, connectionId: 'c1', schema: 's' })
    workspace.activateTab('q')
    workspace.toggleDock() // close
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'a' })
    workspace.toggleDock() // reopen: no table tab active, prior context stays
    expect(workspace.dockOpen).toBe(true)
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'a' })
  })

  it('follows a structure-tab switch like a table tab', () => {
    tableTabs('a')
    const workspace = useWorkspaceStore()
    workspace.activateTab('c1:s.a')
    workspace.openDock()
    workspace.tabs.push({ kind: 'structure', id: 'structure:c1:s.b', connectionId: 'c1', schema: 's', table: 'b' })
    workspace.activateTab('structure:c1:s.b')
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'b' })
    workspace.openDock()
    expect(workspace.dockContext).toEqual({ connectionId: 'c1', schema: 's', table: 'b' })
  })

  it('bumpStructureApplied carries the context and a rising seq', () => {
    const workspace = useWorkspaceStore()
    workspace.bumpStructureApplied({ connectionId: 'c1', schema: 's', table: 'a' })
    expect(workspace.structureApplied).toEqual({ connectionId: 'c1', schema: 's', table: 'a', seq: 1 })
    workspace.bumpStructureApplied({ connectionId: 'c1', schema: 's', table: 'a' })
    expect(workspace.structureApplied?.seq).toBe(2)
  })
})

// dockView is a shape preference like width: it persists and survives a
// reload; junk from an older/corrupt payload falls back to 'ddl'.
describe('dockView persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  it('round-trips through storage', () => {
    useWorkspaceStore().setDockView('info')
    setActivePinia(createPinia())
    expect(useWorkspaceStore().dockView).toBe('info')
    expect(useWorkspaceStore().dockOpen).toBe(false) // the dock was closed when saved
  })

  it('falls back to ddl for unknown values', () => {
    memory.set('kingfisher.workspace', JSON.stringify({ dockView: 'bogus' }))
    setActivePinia(createPinia())
    expect(useWorkspaceStore().dockView).toBe('ddl')
  })
})

// The inspector restores as it stood: open state and inspected object
// come back with the workspace; a junk context reopens contextless.
describe('dock restore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  it('restores the open dock with its inspected object', () => {
    const workspace = useWorkspaceStore()
    workspace.tabs.push({
      kind: 'table',
      id: 'c1:s.a',
      connectionId: 'c1',
      schema: 's',
      table: 'a',
    })
    workspace.activateTab('c1:s.a')
    workspace.openDock({ connectionId: 'c2', schema: 's', table: 'remote' })
    setActivePinia(createPinia())
    const restored = useWorkspaceStore()
    expect(restored.dockOpen).toBe(true)
    expect(restored.dockContext).toEqual({ connectionId: 'c2', schema: 's', table: 'remote' })
  })

  it('a junk context reopens contextless', () => {
    memory.set(
      'kingfisher.workspace',
      JSON.stringify({ dockOpen: true, dockContext: { connectionId: 3 } }),
    )
    setActivePinia(createPinia())
    const restored = useWorkspaceStore()
    expect(restored.dockOpen).toBe(true)
    expect(restored.dockContext).toBeNull()
  })
})

// The empty panel's resume lists: newest first, capped, and a
// consecutive repeat refreshes in place instead of piling up.
describe('resume lists', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  it('records table opens newest-first, deduped, capped at 8', () => {
    const workspace = useWorkspaceStore()
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'a']) {
      workspace.noteRecentTable('c1', 's', name)
    }
    expect(workspace.recentTables.map((entry) => entry.table)).toEqual([
      'a', 'i', 'h', 'g', 'f', 'e', 'd', 'c',
    ])
  })

  it('collapses a consecutive repeat and caps history at 50', () => {
    const workspace = useWorkspaceStore()
    workspace.pushQueryHistory('SELECT 1', 'c1', 's')
    workspace.pushQueryHistory('SELECT 1', 'c1', 's') // consecutive repeat
    workspace.pushQueryHistory('SELECT 2', 'c1', 's')
    expect(workspace.queryHistory.map((entry) => entry.sql)).toEqual(['SELECT 2', 'SELECT 1'])
    for (let index = 0; index < 60; index++) {
      workspace.pushQueryHistory(`SELECT ${index}`, 'c1', 's')
    }
    expect(workspace.queryHistory).toHaveLength(50)
    expect(workspace.queryHistory[0]?.sql).toBe('SELECT 59')
  })
})

// newQuery is what every entry (menu, Ctrl+T, strip double-click) funnels
// through: the newest contextful tab wins, and with zero tabs the first
// connection's default database keeps the entries alive.
describe('newQuery', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    memory.clear()
  })

  it('falls back to the first connection with zero tabs', async () => {
    vi.mocked(listConnections).mockResolvedValue([
      { id: 'c1', name: 'local', database: 'app' },
    ] as Awaited<ReturnType<typeof listConnections>>)
    const workspace = useWorkspaceStore()
    await workspace.newQuery()
    expect(workspace.tabs).toHaveLength(1)
    expect(workspace.tabs[0]).toMatchObject({ kind: 'query', connectionId: 'c1', schema: 'app' })
  })

  it('prefers the newest contextful tab over the api', async () => {
    vi.mocked(listConnections).mockResolvedValue([])
    const workspace = useWorkspaceStore()
    workspace.tabs.push({ kind: 'canvas', id: 'canvas' }) // carries no context
    workspace.tabs.push({ kind: 'query', id: 'q1', sequence: 1, connectionId: 'c9', schema: 'ctx' })
    workspace.activateTab('canvas')
    await workspace.newQuery()
    expect(workspace.tabs.at(-1)).toMatchObject({
      kind: 'query',
      connectionId: 'c9',
      schema: 'ctx',
    })
  })
})

describe('the reset notice (unreadable persisted state)', () => {
  beforeEach(() => {
    memory.clear()
    setActivePinia(createPinia())
  })

  it('flags a corrupt workspace and clears the blob on acknowledge', () => {
    memory.set('kingfisher.workspace', '{not json')
    const workspace = useWorkspaceStore()
    expect(workspace.tabs).toHaveLength(0)
    expect(workspace.workspaceReset).toBe(true)

    workspace.acknowledgeWorkspaceReset()
    expect(workspace.workspaceReset).toBe(false)
    // the unreadable blob is gone — the next reload starts quiet
    expect(JSON.parse(memory.get('kingfisher.workspace') ?? '""')).toHaveProperty('tabs')
  })

  it('a healthy workspace stays quiet', () => {
    const workspace = useWorkspaceStore()
    expect(workspace.workspaceReset).toBe(false)
  })
})

describe('footer tabReadout and valueEditorInset', () => {
  beforeEach(() => {
    memory.clear()
    setActivePinia(createPinia())
  })

  it('tracks active tab readout and drops entries when tabs close', () => {
    const workspace = useWorkspaceStore()
    workspace.tabs.push(
      { kind: 'table', id: 'c1:s.a', connectionId: 'c1', schema: 's', table: 'a' },
      { kind: 'table', id: 'c1:s.b', connectionId: 'c1', schema: 's', table: 'b' },
      { kind: 'query', id: 'q1', sequence: 1, connectionId: 'c1', schema: 's' },
    )
    workspace.activateTab('c1:s.a')
    workspace.setTabReadout('c1:s.a', { text: 'SELECT * FROM a' })
    workspace.setTabReadout('c1:s.b', { text: 'apply failed', tone: 'error' })

    expect(workspace.activeTabReadout).toEqual({ text: 'SELECT * FROM a' })
    workspace.activateTab('c1:s.b')
    expect(workspace.activeTabReadout).toEqual({ text: 'apply failed', tone: 'error' })
    workspace.activateTab('q1')
    expect(workspace.activeTabReadout).toBeNull()

    workspace.closeTab('c1:s.a')
    expect(workspace.tabReadout['c1:s.a']).toBeUndefined()
    workspace.closeConnectionWorkspace('c1')
    expect(workspace.tabReadout['c1:s.b']).toBeUndefined()
  })

  it('reserves only the verb bar height for table and structure tabs', () => {
    const workspace = useWorkspaceStore()
    workspace.tabs.push(
      { kind: 'table', id: 'c1:s.a', connectionId: 'c1', schema: 's', table: 'a' },
      { kind: 'structure', id: 'structure:c1:s.a', connectionId: 'c1', schema: 's', table: 'a' },
      { kind: 'query', id: 'q1', sequence: 1, connectionId: 'c1', schema: 's' },
    )
    workspace.activateTab('c1:s.a')
    expect(workspace.valueEditorInset).toBe('calc(1.75rem + 1px)')
    workspace.activateTab('structure:c1:s.a')
    expect(workspace.valueEditorInset).toBe('calc(1.75rem + 1px)')
    workspace.activateTab('q1')
    expect(workspace.valueEditorInset).toBe('0px')
  })
})
