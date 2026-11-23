import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyStructure, planStructure } from '@/api/structure'
import { fetchColumns, fetchTableInfo } from '@/api/metadata'
import { RpcError } from '@/api/rpc'
import { useStructureEdit } from './useStructureEdit'

// RpcError stays a value import in the composable (instanceof checks).
vi.mock('@/api/rpc', () => ({
  RpcError: class extends Error {
    constructor(
      public code: string,
      public params?: Record<string, unknown>,
    ) {
      super(code)
    }
  },
}))
vi.mock('@/api/structure', () => ({
  planStructure: vi.fn(() => Promise.resolve({})),
  applyStructure: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/api/metadata', () => ({
  fetchColumns: vi.fn(() => Promise.resolve([])),
  fetchTableInfo: vi.fn(() => Promise.resolve({ properties: [] })),
  invalidateColumns: vi.fn(),
}))
vi.mock('@/api/query', () => ({
  cancelQuery: vi.fn(() => Promise.resolve()),
}))

const mockedPlan = vi.mocked(planStructure)
const mockedApply = vi.mocked(applyStructure)
const mockedFetchColumns = vi.mocked(fetchColumns)
const mockedFetchTableInfo = vi.mocked(fetchTableInfo)

beforeEach(() => {
  vi.clearAllMocks()
  mockedPlan.mockImplementation(() =>
    Promise.resolve({ statements: [], worst_tier: 'instant', confirm_hash: 'hash-1' } as never),
  )
})

const liveColumns = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'label', type: 'varchar(50)', nullable: true, is_primary: false, comment: '' },
  { name: 'gen', type: 'int', nullable: true, is_primary: false, comment: '', extra: 'VIRTUAL GENERATED' },
]

/** The composable plus a loaded live snapshot; the harness awaits the
 *  initial load so each test starts from a staged draft. */
async function harness() {
  mockedFetchColumns.mockResolvedValue(liveColumns as never)
  mockedFetchTableInfo.mockResolvedValue({
    properties: [{ name: 'Comment', value: 'the table' }],
  } as never)
  const edit = useStructureEdit({ connectionId: 'c', schema: 's', table: 't' })
  await edit.load()
  return edit
}

function draftPayloadOf() {
  return mockedPlan.mock.calls.at(-1)?.[0]
}

describe('useStructureEdit staging', () => {
  it('stages a clean draft: no changes, nothing dirty', async () => {
    const edit = await harness()
    expect(edit.changes.value).toEqual([])
    expect(edit.dirtyCount.value).toBe(0)
    expect(edit.draft.value).toHaveLength(3)
  })

  it('keeps the empty string and null distinct as staged defaults', async () => {
    const edit = await harness()
    const id = edit.draft.value[1].id
    edit.stageField(id, 'default', '')
    expect(edit.draft.value[1].default).toBe('')
    edit.stageField(id, 'default', null)
    expect(edit.draft.value[1].default).toBeNull()
    edit.stageField(id, 'default', "O'Brien")
    expect(edit.draft.value[1].default).toBe("O'Brien")
  })

  it('counts edits, adds, drops, and the table comment as dirty', async () => {
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'wording')
    expect(edit.dirtyCount.value).toBe(1)

    edit.addColumn()
    edit.stageField(edit.draft.value[3].id, 'name', 'fresh')
    edit.stageField(edit.draft.value[3].id, 'type', 'int')
    expect(edit.dirtyCount.value).toBe(2)

    edit.stageDelete(edit.draft.value[1].id)
    expect(edit.dirtyCount.value).toBe(2) // wording edit left with its row; add + drop remain

    edit.tableComment.value = 'reworded'
    expect(edit.dirtyCount.value).toBe(3)

    edit.resetAll()
    expect(edit.dirtyCount.value).toBe(0)
    expect(edit.tableComment.value).toBe('the table')
  })

  it('stages edits on every row kind and trims names', async () => {
    const edit = await harness()
    // Generated and PK rows edit like any other — the bill guards.
    edit.stageField(edit.draft.value[2].id, 'comment', 'gen edits')
    expect(edit.draft.value[2].comment).toBe('gen edits')
    edit.stageField(edit.draft.value[0].id, 'comment', 'pk edits')
    expect(edit.draft.value[0].comment).toBe('pk edits')
    edit.stageField(edit.draft.value[1].id, 'name', '  title  ')
    expect(edit.draft.value[1].name).toBe('title')
  })

  it('stages deletes reversibly — live rows dim, brand-new rows leave', async () => {
    const edit = await harness()
    edit.stageDelete(edit.draft.value[2].id) // generated included
    edit.stageDelete(edit.draft.value[0].id)
    expect(edit.draft.value.map((row) => row.deleted)).toEqual([true, undefined, true])
    expect(edit.dirtyCount.value).toBe(2) // two drops in the plan
    edit.unstageDelete(edit.draft.value[0].id)
    expect(edit.dirtyCount.value).toBe(1)
    edit.addColumn()
    edit.stageField(edit.draft.value[3].id, 'name', 'fresh')
    edit.stageField(edit.draft.value[3].id, 'type', 'int')
    edit.stageDelete(edit.draft.value[3].id) // a brand-new row leaves outright
    expect(edit.draft.value).toHaveLength(3)
    expect(edit.dirtyCount.value).toBe(1) // the drop alone
  })

  it('moves rows freely across every row kind', async () => {
    const edit = await harness()
    edit.moveRow(edit.draft.value[1].id, 1) // label below the generated row
    expect(edit.draft.value.map((row) => row.name)).toEqual(['id', 'gen', 'label'])
    // The plan's fewest-moves rule seats this with one row's change.
    expect(edit.dirtyCount.value).toBe(1)
  })

  it('seats a row at an arbitrary index — the drag grip (clamped)', async () => {
    const edit = await harness()
    edit.moveRowTo(edit.draft.value[0].id, 2)
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    edit.moveRowTo(edit.draft.value[2].id, 99) // out of range clamps to the tail
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    edit.moveRowTo(edit.draft.value[1].id, 1) // same seat is a no-op
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    expect(edit.dirtyCount.value).toBe(1) // LIS: one row's seat change
  })

  it('stages a batch of deletes — the selection-spanning delete', async () => {
    const edit = await harness()
    edit.selectedRowId.value = edit.draft.value[0].id
    edit.stageDeletes([edit.draft.value[0].id, edit.draft.value[2].id])
    expect(edit.draft.value.map((row) => row.name)).toEqual(['id', 'label', 'gen']) // rows stay, dimmed
    expect(edit.draft.value.filter((row) => row.deleted)).toHaveLength(2)
    expect(edit.dirtyCount.value).toBe(2) // two drops
    edit.stageDeletes([999]) // unknown ids stage nothing
    expect(edit.dirtyCount.value).toBe(2)
  })
})

describe('useStructureEdit plan', () => {
  it('plans a debounced draft payload with the live columns echoed', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'type', 'varchar(80)')
    await vi.advanceTimersByTimeAsync(500)

    const payload = draftPayloadOf()
    expect(payload).toMatchObject({ connection_id: 'c', schema: 's', table: 't' })
    expect(payload?.columns).toHaveLength(3)
    expect(payload?.columns[1]).toMatchObject({ origin: 'label', name: 'label', type: 'varchar(80)' })
    expect(payload?.table_comment).toBe('the table')
    vi.useRealTimers()
  })

  it('does not plan a clean draft, and clears the plan when the draft empties', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'x')
    await vi.advanceTimersByTimeAsync(500)
    expect(edit.plan.value).not.toBeNull()

    edit.resetAll()
    await vi.advanceTimersByTimeAsync(500)
    expect(edit.plan.value).toBeNull()
    expect(mockedPlan).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('keeps the plan error for the bill to show (a conflict, say)', async () => {
    vi.useFakeTimers()
    mockedPlan.mockRejectedValueOnce(
      new RpcError('structure.plan_conflict', { reason: 'x' }) as never,
    )
    const edit = await harness()
    edit.addColumn()
    edit.stageField(edit.draft.value[3].id, 'name', 'x')
    edit.stageField(edit.draft.value[3].id, 'type', 'int')
    await vi.advanceTimersByTimeAsync(500)
    expect(edit.plan.value).toBeNull()
    expect(edit.planError.value?.code).toBe('structure.plan_conflict')
    vi.useRealTimers()
  })

  it('holds the plan through a drag gesture — one replan on release, none per swap', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    const id = edit.draft.value[2].id
    edit.holdPlan()
    // the gesture: several swaps in a row, each a draft mutation —
    // ending displaced (a gesture that ends where it started empties
    // the draft again and replans nothing, a different path)
    edit.moveRowTo(id, 0)
    edit.moveRowTo(id, 2)
    edit.moveRowTo(id, 1)
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(0) // mid-gesture: no server round-trip
    expect(edit.planning.value).toBe(true) // the band flags the stale plan

    edit.releasePlan()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(1) // one replan covers the gesture
    expect(edit.planning.value).toBe(false)
    vi.useRealTimers()
  })

  it('releases a hold that changed nothing without replanning', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    edit.holdPlan()
    edit.releasePlan() // a bare grip click: no mutation ever fired
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(0)
    expect(edit.planning.value).toBe(false)
    vi.useRealTimers()
  })
})

describe('useStructureEdit apply', () => {
  it('applies the reviewed hash and reports the run in data', async () => {
    vi.useFakeTimers()
    mockedApply.mockResolvedValue({ statuses: [], applied: 0 } as never)
    const edit = await harness()
    edit.addColumn()
    edit.stageField(edit.draft.value[3].id, 'name', 'fresh')
    edit.stageField(edit.draft.value[3].id, 'type', 'int')
    await vi.advanceTimersByTimeAsync(500) // the plan lands before the bill opens
    await edit.applyPlan(edit.plan.value!)

    expect(mockedApply.mock.calls.at(-1)?.[0]).toMatchObject({
      connection_id: 'c',
      confirm_hash: 'hash-1',
    })
    // A reported run keeps the draft — the reload is the host's call.
    expect(edit.dirtyCount.value).toBe(1)
    expect(edit.applying.value).toBe(false)
    vi.useRealTimers()
  })

  it('propagates a drift refusal so the host can say so', async () => {
    vi.useFakeTimers()
    mockedApply.mockRejectedValue(
      new RpcError('structure.drifted') as never,
    )
    const edit = await harness()
    edit.addColumn()
    edit.stageField(edit.draft.value[3].id, 'name', 'fresh')
    edit.stageField(edit.draft.value[3].id, 'type', 'int')
    await vi.advanceTimersByTimeAsync(500)
    await expect(edit.applyPlan(edit.plan.value!)).rejects.toThrow('structure.drifted')
    vi.useRealTimers()
  })

  it('reload refetches and rebuilds the draft after an apply', async () => {
    const edit = await harness()
    edit.addColumn()
    mockedFetchColumns.mockResolvedValue([
      ...liveColumns,
      { name: 'fresh', type: 'int', nullable: true, is_primary: false, comment: '' },
    ] as never)
    await edit.reload()
    expect(edit.draft.value).toHaveLength(4)
    expect(edit.dirtyCount.value).toBe(0)
  })
})
