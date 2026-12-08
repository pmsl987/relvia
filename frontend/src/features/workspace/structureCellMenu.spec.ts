import { beforeEach, describe, expect, it, vi } from 'vitest'
import { structureCellMenu, type StructureCellMenuIO } from './structureCellMenu'
import type { MenuScope } from '@/components/grid/draft/menu'

// One canonical slot shape for every tab: the remove and restore
// slots merge their single and batch forms over the spanning
// selection. The tests drive the entries the way the renderer does.

function scope(overrides: Partial<MenuScope<number>> = {}): MenuScope<number> {
  return {
    x: 0,
    y: 0,
    rowIndex: 0,
    column: 'Field',
    value: 'v',
    text: 'v',
    rowId: 10,
    rowDeleted: false,
    selectedRows: null,
    selectedCells: [],
    removeBatchIds: null,
    restoreBatchIds: null,
    unstageCell: null,
    unstageCellBatch: null,
    ...overrides,
  }
}

function io(): StructureCellMenuIO {
  return {
    t: (key, params) => (params && 'count' in params ? `${key}(${params.count})` : key),
    locked: () => false,
    stageable: () => true,
    stamp: () => 1,
    rowAt: () => ({ id: 10, deleted: false, isNew: false }),
    fieldOf: (column) => column,
    stagedFieldsOf: () => new Set<string>(),
    add: vi.fn(),
    insertBefore: vi.fn(),
    removeOne: vi.fn(),
    removeMany: vi.fn(),
    restoreOne: vi.fn(),
    restoreMany: vi.fn(),
    unstageCell: vi.fn(),
    unstageCells: vi.fn(),
    pasteIntoCell: vi.fn(),
    words: {
      add: 'words.add',
      insert: 'words.insert',
      remove: 'words.remove',
      removeMany: 'words.removeMany',
      restoreMany: 'words.restoreMany',
      undelete: 'words.undelete',
    },
  }
}

function entryOf(factory: ReturnType<typeof structureCellMenu>, verb: string) {
  const found = factory.items.find((candidate) => candidate.verb === verb)
  if (!found || 'divider' in found || 'children' in found) throw new Error(`no leaf entry: ${verb}`)
  return found
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('structureCellMenu remove slot', () => {
  it('a lone click reads the single term and removes the row', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const remove = entryOf(factory, 'words.remove')
    expect(remove.visible?.(scope())).toBe(true)
    expect(remove.label?.(scope())).toBe('words.remove')
    remove.run(scope())
    expect(fake.removeOne).toHaveBeenCalledWith(10)
    expect(fake.removeMany).not.toHaveBeenCalled()
  })

  it('a spanning selection reads the counted term and removes the bucket', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const remove = entryOf(factory, 'words.remove')
    const batch = scope({ removeBatchIds: [10, 11, 12] })
    expect(remove.label?.(batch)).toBe('words.removeMany(3)')
    remove.run(batch)
    expect(fake.removeMany).toHaveBeenCalledWith([10, 11, 12])
  })

  it('a deleted clicked row keeps the batch delete on the menu', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const remove = entryOf(factory, 'words.remove')
    expect(remove.visible?.(scope({ rowDeleted: true }))).toBe(false)
    expect(remove.visible?.(scope({ rowDeleted: true, removeBatchIds: [11] }))).toBe(true)
  })
})

describe('structureCellMenu restore slot', () => {
  it('a lone deleted row reads the undelete term', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const restore = entryOf(factory, 'words.undelete')
    expect(restore.visible?.(scope({ rowDeleted: true }))).toBe(true)
    expect(restore.label?.(scope({ rowDeleted: true }))).toBe('words.undelete')
    restore.run(scope({ rowDeleted: true }))
    expect(fake.restoreOne).toHaveBeenCalledWith(10)
  })

  it('a mixed selection restores the bucket in one slot', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const restore = entryOf(factory, 'words.undelete')
    const mixed = scope({ rowDeleted: true, restoreBatchIds: [11, 12] })
    expect(restore.visible?.(mixed)).toBe(true)
    expect(restore.label?.(mixed)).toBe('words.restoreMany(2)')
    restore.run(mixed)
    expect(fake.restoreMany).toHaveBeenCalledWith([11, 12])
  })

  it('a live clicked row over live rows keeps the slot off', () => {
    const fake = io()
    const factory = structureCellMenu(fake)
    const restore = entryOf(factory, 'words.undelete')
    expect(restore.visible?.(scope())).toBe(false)
  })
})

describe('structureCellMenu sections', () => {
  it('the shared run sits in the grammar’s sections, dividers between', () => {
    const factory = structureCellMenu(io())
    expect(factory.items.map((candidate) => candidate.verb)).toEqual([
      'cellMenu.copy',
      'structure.menu.paste',
      'structure.menu.divider1',
      'structure.menu.revertCell',
      'structure.menu.revertCells',
      'structure.menu.divider2',
      'words.add',
      'words.insert',
      'words.remove',
      'words.undelete',
    ])
  })

  it('the gate drops the staged verbs and keeps the copy', () => {
    const fake = io()
    fake.stageable = () => false
    const factory = structureCellMenu(fake)
    const visible = factory.items.filter(
      (candidate) => !('divider' in candidate) && candidate.visible?.(scope()) !== false,
    )
    expect(visible.map((candidate) => candidate.verb)).toEqual(['cellMenu.copy'])
  })
})
