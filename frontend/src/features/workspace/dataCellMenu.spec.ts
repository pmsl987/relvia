import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dataCellMenu, type DataCellMenuIO } from './dataCellMenu'
import type { MenuScope } from '@/components/grid/draft/menu'
import type { CoordinateRowRef } from '@/components/grid/draft/refs'
import type { DataRowRef } from './useTableEdit'
import { copyText } from '@/lib/clipboard'

vi.mock('@/lib/clipboard', () => ({ copyText: vi.fn() }))

// The factory is the menu's behavior: visibility, labels, and the
// verbs' plumbing run against the scope snapshot alone — the tests
// drive the entries the way the renderer does.

const coordinate = (index = 0): CoordinateRowRef => ({ kind: 'coordinate', index, pageEpoch: 1 })
const insert = (rowId = 'ins-1'): DataRowRef => ({ kind: 'identity', rowId })

function scope(overrides: Partial<MenuScope<DataRowRef>> = {}): MenuScope<DataRowRef> {
  return {
    x: 0,
    y: 0,
    rowIndex: 0,
    column: 'c1',
    value: 'v',
    text: 'v',
    rowId: coordinate(),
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

function io(): DataCellMenuIO {
  return {
    t: (key, params) =>
      params && 'count' in params ? `${key}(${params.count})` : key,
    stageable: () => true,
    stale: () => false,
    rowAt: () => ({ id: coordinate(), deleted: false, isNew: false }),
    revert: { fieldOf: (column) => column, stagedFieldsOf: () => new Set(['c1']) },
    primaryKeys: () => ['pk'],
    stagedDeletedRows: () => new Set<number>(),
    jumpTargets: () => [],
    openDialog: vi.fn(),
    removeRows: vi.fn(),
    unstageCellAt: vi.fn(),
    unstageCellsByTargets: vi.fn(),
    unstageDeletes: vi.fn(),
    unstageDeleteAt: vi.fn(),
    stageNulls: vi.fn(),
    clipboardText: vi.fn(() => Promise.resolve('')),
    pasteMatrixAt: vi.fn(),
    insertRow: vi.fn(),
    showPlannedNotice: vi.fn(),
  }
}

function entryOf(factory: ReturnType<typeof dataCellMenu>, verb: string) {
  const found = factory.entries.find((candidate) => candidate.verb === verb)
  if (!found || 'divider' in found || 'children' in found) throw new Error(`no leaf entry: ${verb}`)
  return found
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('dataCellMenu copy slot', () => {
  it('a lone cell reads the plain copy term, a selection the counted one', () => {
    const factory = dataCellMenu(io())
    const copy = entryOf(factory, 'cellMenu.copy')
    expect(copy.label?.(scope())).toBe('cellMenu.copy')
    expect(copy.label?.(scope({ selectedCells: [{ row: 0, column: 'c1' }] }))).toBe(
      'cellMenu.copySelection',
    )
  })

  it('copies the snapshot text — the selection TSV or the cell value', () => {
    const factory = dataCellMenu(io())
    const copy = entryOf(factory, 'cellMenu.copy')
    copy.run(scope({ text: 'the-value' }))
    expect(copyText).toHaveBeenCalledWith('the-value')
  })

  it('an all-empty text leaves the slot off', () => {
    const factory = dataCellMenu(io())
    const copy = entryOf(factory, 'cellMenu.copy')
    expect(copy.visible?.(scope({ text: '' }))).toBe(false)
    expect(copy.visible?.(scope({ text: 'x' }))).toBe(true)
  })
})

describe('dataCellMenu paste verb', () => {
  it('stages only while the grid stages', () => {
    const fake = io()
    fake.stageable = () => false
    const factory = dataCellMenu(fake)
    const paste = entryOf(factory, 'cellMenu.paste')
    expect(paste.visible?.(scope())).toBe(false)
  })

  it('a single value pastes whole into the clicked cell', async () => {
    const fake = io()
    fake.clipboardText = () => Promise.resolve('plain')
    const factory = dataCellMenu(fake)
    entryOf(factory, 'cellMenu.paste').run(scope())
    await vi.waitFor(() => {
      expect(fake.pasteMatrixAt).toHaveBeenCalledWith([['plain']], expect.anything())
    })
  })

  it('a TSV block walks the matrix cell by cell', async () => {
    const fake = io()
    fake.clipboardText = () => Promise.resolve('a\tb\nc\td')
    const factory = dataCellMenu(fake)
    entryOf(factory, 'cellMenu.paste').run(scope())
    await vi.waitFor(() => {
      expect(fake.pasteMatrixAt).toHaveBeenCalledWith(
        [
          ['a', 'b'],
          ['c', 'd'],
        ],
        expect.anything(),
      )
    })
  })

  it('an empty clipboard pastes nothing', async () => {
    const fake = io()
    fake.clipboardText = () => Promise.resolve('')
    const factory = dataCellMenu(fake)
    entryOf(factory, 'cellMenu.paste').run(scope())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.pasteMatrixAt).not.toHaveBeenCalled()
  })

  it('the paste voids itself when the world moved during the read', async () => {
    const fake = io()
    fake.clipboardText = () => Promise.resolve('x')
    fake.stale = () => true
    const factory = dataCellMenu(fake)
    entryOf(factory, 'cellMenu.paste').run(scope())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.pasteMatrixAt).not.toHaveBeenCalled()
  })

  it('a quoted single value parses through the clipboard grammar', async () => {
    const fake = io()
    fake.clipboardText = () => Promise.resolve('"say ""hi"""')
    const factory = dataCellMenu(fake)
    entryOf(factory, 'cellMenu.paste').run(scope())
    await vi.waitFor(() => {
      expect(fake.pasteMatrixAt).toHaveBeenCalledWith([['say "hi"']], expect.anything())
    })
  })
})

describe('dataCellMenu set-null eligibility', () => {
  it('a key cell is never null-eligible on a current row', () => {
    const fake = io()
    const factory = dataCellMenu(fake)
    const setNull = entryOf(factory, 'cellMenu.setNull')
    expect(setNull.visible?.(scope({ column: 'pk' }))).toBe(false)
    expect(setNull.visible?.(scope({ column: 'c1' }))).toBe(true)
  })

  it('every insert-row cell is eligible — the key is the user’s to give', () => {
    const fake = io()
    fake.rowAt = () => ({ id: insert(), deleted: false, isNew: true })
    const factory = dataCellMenu(fake)
    const setNull = entryOf(factory, 'cellMenu.setNull')
    expect(setNull.visible?.(scope({ column: 'pk', rowId: insert() }))).toBe(true)
  })

  it('a staged-deleted row’s cells belong to its delete', () => {
    const fake = io()
    fake.stagedDeletedRows = () => new Set([3])
    const factory = dataCellMenu(fake)
    const setNull = entryOf(factory, 'cellMenu.setNull')
    expect(setNull.visible?.(scope({ rowIndex: 3, rowId: coordinate(3) }))).toBe(false)
  })

  it('the batch verb counts the eligible cells only', () => {
    const fake = io()
    fake.stagedDeletedRows = () => new Set([3])
    const factory = dataCellMenu(fake)
    const setNulls = entryOf(factory, 'cellMenu.setNulls')
    const mixed = scope({
      selectedCells: [
        { row: 0, column: 'c1' },
        { row: 1, column: 'c1' },
        { row: 3, column: 'c1' },
        { row: 1, column: 'pk' },
      ],
    })
    expect(setNulls.visible?.(mixed)).toBe(true)
    expect(setNulls.label?.(mixed)).toBe('cellMenu.setNulls(2)')
    setNulls.run(mixed)
    expect(fake.stageNulls).toHaveBeenCalledWith([
      { row: 0, column: 'c1' },
      { row: 1, column: 'c1' },
    ])
  })

  it('a one-cell batch reads the single term', () => {
    const fake = io()
    fake.stagedDeletedRows = () => new Set([3])
    const factory = dataCellMenu(fake)
    const setNulls = entryOf(factory, 'cellMenu.setNulls')
    const one = scope({
      selectedCells: [
        { row: 0, column: 'c1' },
        { row: 3, column: 'c1' },
      ],
    })
    expect(setNulls.label?.(one)).toBe('cellMenu.setNull')
  })
})

describe('dataCellMenu row verbs', () => {
  it('the delete slot reads the batch, a lone click the row', () => {
    const fake = io()
    const factory = dataCellMenu(fake)
    const remove = entryOf(factory, 'cellMenu.deleteRow')
    remove.run(scope({ removeBatchIds: [coordinate(1), coordinate(2)] }))
    expect(fake.removeRows).toHaveBeenCalledWith([coordinate(1), coordinate(2)])
    remove.run(scope())
    expect(fake.removeRows).toHaveBeenCalledWith([coordinate()])
  })

  it('a deleted clicked row keeps the batch delete on the menu', () => {
    const fake = io()
    const factory = dataCellMenu(fake)
    const remove = entryOf(factory, 'cellMenu.deleteRow')
    const mixed = scope({ rowDeleted: true, removeBatchIds: [coordinate(1)] })
    expect(remove.visible?.(mixed)).toBe(true)
    expect(remove.visible?.(scope({ rowDeleted: true }))).toBe(false)
  })

  it('the restore verb routes the bucket and the lone row differently', () => {
    const fake = io()
    const factory = dataCellMenu(fake)
    const undelete = entryOf(factory, 'cellMenu.undeleteRow')
    undelete.run(scope({ restoreBatchIds: [coordinate(1), coordinate(2)] }))
    expect(fake.unstageDeletes).toHaveBeenCalledWith([1, 2])
    undelete.run(scope({ rowDeleted: true }))
    expect(fake.unstageDeleteAt).toHaveBeenCalledWith(coordinate())
  })

  it('the insert-row entry runs the page’s add verb', () => {
    const fake = io()
    const factory = dataCellMenu(fake)
    entryOf(factory, 'edit.addRow').run(scope())
    expect(fake.insertRow).toHaveBeenCalled()
  })
})

describe('dataCellMenu sections', () => {
  it('the entries sit in the grammar’s sections, dividers between', () => {
    const factory = dataCellMenu(io())
    expect(factory.entries.map((candidate) => candidate.verb)).toEqual([
      'cellMenu.copy',
      'cellMenu.paste',
      'dataMenu.divider1',
      'cellMenu.related',
      'dataMenu.divider2',
      'cellMenu.undo',
      'cellMenu.undoChanges',
      'cellMenu.setNull',
      'cellMenu.setNulls',
      'dataMenu.divider3',
      'cellMenu.undeleteRow',
      'cellMenu.deleteRow',
      'edit.addRow',
      'dataMenu.divider4',
      'cellMenu.filter',
    ])
  })
})
