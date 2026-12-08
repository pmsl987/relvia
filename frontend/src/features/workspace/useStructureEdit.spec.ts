import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyStructure, planStructure, readStructure } from '@/api/structure'
import { fetchColumns, fetchTableInfo } from '@/api/metadata'
import { effectScope } from 'vue'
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
  readStructure: vi.fn(() => Promise.resolve({})),
}))
vi.mock('@/api/metadata', () => ({
  fetchColumns: vi.fn(() => Promise.resolve([])),
  fetchTableInfo: vi.fn(() => Promise.resolve({ properties: [], indexes: [] })),
  invalidateColumns: vi.fn(),
}))
vi.mock('@/api/query', () => ({
  cancelQuery: vi.fn(() => Promise.resolve()),
}))

const mockedPlan = vi.mocked(planStructure)
const mockedApply = vi.mocked(applyStructure)
const mockedRead = vi.mocked(readStructure)
const mockedFetchColumns = vi.mocked(fetchColumns)
const mockedFetchTableInfo = vi.mocked(fetchTableInfo)

beforeEach(() => {
  vi.clearAllMocks()
  mockedPlan.mockImplementation(() =>
    Promise.resolve({ statements: [], worst_tier: 'instant', confirm_hash: 'hash-1' } as never),
  )
})

const currentColumns = [
  { name: 'id', type: 'int', nullable: false, is_primary: true, comment: '' },
  { name: 'label', type: 'varchar(50)', nullable: true, is_primary: false, comment: '' },
  { name: 'gen', type: 'int', nullable: true, is_primary: false, comment: '', extra: 'VIRTUAL GENERATED' },
]

/** The composable runs inside an effect scope the test stops on
 *  teardown: its plan timer and watch would otherwise outlive the test
 *  and fire their debounced calls into whichever test runs next. */
let scope: ReturnType<typeof effectScope> | null = null

afterEach(() => {
  // A failing body leaks its fake timers into the following cases.
  vi.useRealTimers()
  scope?.stop()
  scope = null
})

/** The composable plus a loaded current snapshot; the harness awaits the
 *  initial load so each test starts from a staged draft. The snapshot
 *  mirrors the current columns the metadata reads report, so the plan's
 *  diff base and the staged grid agree. */
async function harness() {
  mockedFetchColumns.mockResolvedValue(currentColumns as never)
  mockedFetchTableInfo.mockResolvedValue({
    properties: [{ name: 'Comment', value: 'the table' }],
    indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
  } as never)
  mockedRead.mockResolvedValue({
    schema: 's',
    table: 't',
    options: { engine: 'InnoDB', charset: '', collation: '', row_format: '', comment: '' },
    primary_key: ['id'],
    columns: [
      { name: 'id', type: 'int', nullable: false, comment: '', extra: '' },
      { name: 'label', type: 'varchar(50)', nullable: true, comment: '', extra: '' },
      { name: 'gen', type: 'int', nullable: true, comment: '', extra: 'VIRTUAL GENERATED' },
    ],
    indexes: [],
    foreign_keys: [],
    checks: [],
    triggers: [],
  } as never)
  scope = effectScope()
  const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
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

  it('a blank Type text stages nothing — the wire reads it as carry-current', async () => {
    const edit = await harness()
    const row = edit.draft.value[1]
    edit.stageField(row.id, 'type', '')
    edit.stageField(row.id, 'type', '  ')
    expect(row.type).toBe('varchar(50)')
    expect(edit.fieldsLedger.actions.value).toHaveLength(0)
    expect(edit.dirtyCount.value).toBe(0)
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
    // Generated and PK rows edit like any other — the review step
    // guards them.
    edit.stageField(edit.draft.value[2].id, 'comment', 'gen edits')
    expect(edit.draft.value[2].comment).toBe('gen edits')
    edit.stageField(edit.draft.value[0].id, 'comment', 'pk edits')
    expect(edit.draft.value[0].comment).toBe('pk edits')
    edit.stageField(edit.draft.value[1].id, 'name', '  title  ')
    expect(edit.draft.value[1].name).toBe('title')
  })

  it('stages deletes reversibly — current rows dim, brand-new rows leave', async () => {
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
    // The plan's fewest-moves rule treats this as one row's change.
    expect(edit.dirtyCount.value).toBe(1)
  })

  it('places a row at an arbitrary index — the drag handle (clamped)', async () => {
    const edit = await harness()
    edit.moveRowTo(edit.draft.value[0].id, 2)
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    edit.moveRowTo(edit.draft.value[2].id, 99) // out of range clamps to the tail
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    edit.moveRowTo(edit.draft.value[1].id, 1) // the same position is a no-op
    expect(edit.draft.value.map((row) => row.name)).toEqual(['label', 'gen', 'id'])
    expect(edit.dirtyCount.value).toBe(1) // LIS: one row's position change
  })

  it('stages the primary membership as a set: claim, revoke, move', async () => {
    const edit = await harness()
    const id = edit.draft.value[0].id // the current key's row
    const labelId = edit.draft.value[1].id
    expect(edit.draft.value[0].primary).toBe(true)
    expect(edit.dirtyCount.value).toBe(0)

    edit.stageField(labelId, 'primary', true) // a second member: composite
    expect(edit.draft.value[1].primary).toBe(true)
    expect(edit.draft.value[1].nullable).toBe(true) // staging never touches other fields
    expect(edit.dirtyCount.value).toBe(1) // one modify: primary plus its rendered nullability

    edit.stageField(labelId, 'primary', false) // revoke the added member
    expect(edit.dirtyCount.value).toBe(0)

    edit.stageField(id, 'primary', false)
    expect(edit.dirtyCount.value).toBe(1)
    edit.stageField(labelId, 'primary', true) // the key moves
    expect(edit.dirtyCount.value).toBe(2)

    edit.stageField(labelId, 'primary', false)
    edit.stageField(labelId, 'nullable', true)
    edit.stageField(id, 'primary', true) // back on the current holder: clean
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('marks every current composite member and stages around it', async () => {
    mockedFetchColumns.mockResolvedValue([
      { name: 'a', type: 'int', nullable: false, is_primary: true, comment: '' },
      { name: 'b', type: 'int', nullable: false, is_primary: true, comment: '' },
      { name: 'c', type: 'varchar(10)', nullable: true, is_primary: false, comment: '' },
    ] as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [],
      indexes: [{ name: 'PRIMARY', columns: ['a', 'b'], unique: true, kind: 'BTREE' }],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    expect(edit.currentPrimaryKey.value).toEqual(['a', 'b'])
    expect(edit.draft.value.map((row) => row.primary)).toEqual([true, true, false])
    expect(edit.dirtyCount.value).toBe(0)

    edit.stageField(edit.draft.value[2].id, 'primary', true) // widen to (a, b, c)
    expect(edit.dirtyCount.value).toBe(1)
    edit.stageField(edit.draft.value[0].id, 'primary', false) // shrink toward (b, c)
    expect(edit.dirtyCount.value).toBe(2)
  })

  it('stages primary and nullable independently — no cross-field coupling', async () => {
    const edit = await harness()
    const id = edit.draft.value[0].id
    edit.stageField(id, 'primary', false)
    edit.stageField(id, 'primary', true) // claiming leaves the nullable flag alone
    expect(edit.draft.value[0].nullable).toBe(false)

    // The current id column is NOT NULL; the dirty count stays at zero
    // because the rendered nullability (a member is NOT NULL) matches.
    expect(edit.dirtyCount.value).toBe(0)

    const labelId = edit.draft.value[1].id // an existing nullable column
    edit.stageField(labelId, 'primary', true)
    expect(edit.dirtyCount.value).toBe(1) // primary claim + the rendered NOT NULL state

    // Opening null on the keyed id column stages the flag while the
    // rendered NOT NULL still applies; releasing the key lets it
    // stand.
    edit.stageField(id, 'nullable', true)
    expect(edit.dirtyCount.value).toBe(1) // the rendered state hides the open while the key stays
    edit.stageField(id, 'primary', false)
    expect(edit.dirtyCount.value).toBe(2) // label claim + the id nullable open, each its own modify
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

  it('the primary key order follows the staging order (a re-claim moves to the tail)', async () => {
    const edit = await harness()
    const alpha = edit.addColumn()
    const beta = edit.addColumn()
    edit.stageField(alpha.id, 'name', 'alpha')
    edit.stageField(beta.id, 'name', 'beta')
    edit.stageField(beta.id, 'primary', true)
    edit.stageField(alpha.id, 'primary', true)
    // The staging order (beta first), not the row order and not names.
    expect(edit.primaryColumns.value).toEqual(['id', 'beta', 'alpha'])
    edit.stageField(beta.id, 'primary', false)
    edit.stageField(beta.id, 'primary', true)
    // A re-claim takes the tail again.
    expect(edit.primaryColumns.value).toEqual(['id', 'alpha', 'beta'])
  })

  it('seeds the member order by the current key order, not the row order', async () => {
    mockedFetchColumns.mockResolvedValue([
      { name: 'a', type: 'int', nullable: false, is_primary: true, comment: '' },
      { name: 'b', type: 'int', nullable: false, is_primary: true, comment: '' },
    ] as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [],
      indexes: [{ name: 'PRIMARY', columns: ['b', 'a'], unique: true, kind: 'BTREE' }],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    // An untouched draft keeps the current key's order — no DROP+ADD
    // primary key rides an unrelated edit on such a table.
    expect(edit.primaryColumns.value).toEqual(['b', 'a'])
    // A claim still takes the tail.
    const extra = edit.addColumn()
    edit.stageField(extra.id, 'name', 'c')
    edit.stageField(extra.id, 'primary', true)
    expect(edit.primaryColumns.value).toEqual(['b', 'a', 'c'])
  })
})

describe('useStructureEdit table options staging', () => {
  /** The options harness: the table info carries the option baseline
   *  beside the comment. */
  async function optionsHarness() {
    mockedFetchColumns.mockResolvedValue(currentColumns as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [
        { name: 'Engine', value: 'InnoDB' },
        { name: 'Row format', value: 'Dynamic' },
        { name: 'Auto increment', value: '3' },
        { name: 'Charset', value: 'utf8mb4' },
        { name: 'Collation', value: 'utf8mb4_0900_ai_ci' },
        { name: 'Comment', value: 'the table' },
      ],
      indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    return edit
  }

  it('stages the word fields canonical, the free texts as typed', async () => {
    const edit = await optionsHarness()
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageTableOption('rowFormat', '  compact ')
    expect(edit.tableRowFormat.value).toBe('COMPACT')
    edit.stageTableOption('autoIncrement', ' 5000 ')
    expect(edit.tableAutoIncrement.value).toBe(' 5000 ') // trims at the payload, not the keystroke
    expect(edit.dirtyCount.value).toBe(2)
    edit.resetAll()
    expect(edit.tableRowFormat.value).toBe('Dynamic')
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('an equal echo under a different case or spelling stays clean', async () => {
    const edit = await optionsHarness()
    edit.stageTableOption('engine', 'innodb') // the catalog's CamelCase folds
    expect(edit.tableEngine.value).toBe('innodb')
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageTableOption('rowFormat', 'DYNAMIC')
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageTableOption('autoIncrement', '003') // the counter compares by value
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('a charset pair stages both fields in one undo step', async () => {
    const edit = await optionsHarness()
    edit.stageTableOption('charset', 'latin1:latin1_swedish_ci')
    expect(edit.tableCharset.value).toBe('latin1')
    expect(edit.tableCollation.value).toBe('latin1_swedish_ci')
    expect(edit.dirtyCount.value).toBe(2)
    edit.undoFields()
    expect(edit.tableCharset.value).toBe('utf8mb4') // one undo leaves the pair whole
    expect(edit.tableCollation.value).toBe('utf8mb4_0900_ai_ci')
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('one option typing run merges into one undo step', async () => {
    const edit = await optionsHarness()
    edit.stageTableOption('autoIncrement', '50')
    edit.stageTableOption('autoIncrement', '500')
    expect(edit.tableAutoIncrement.value).toBe('500')
    edit.undoFields()
    expect(edit.tableAutoIncrement.value).toBe('3') // the run leaves whole
  })

  it('the payload travels only the drifted options, trimmed at the boundary', async () => {
    vi.useFakeTimers()
    const edit = await optionsHarness()
    edit.stageTableOption('rowFormat', 'COMPACT')
    edit.stageTableOption('autoIncrement', ' 5000 ')
    await vi.advanceTimersByTimeAsync(500)
    const payload = draftPayloadOf()
    expect(payload?.row_format).toBe('COMPACT')
    expect(payload?.auto_increment).toBe('5000')
    expect(payload?.engine).toBeUndefined() // untouched fields stay in the wire's absent form
    expect(payload?.charset).toBeUndefined()
    expect(payload?.collation).toBeUndefined()
    expect(payload?.table_comment).toBe('the table')
    vi.useRealTimers()
  })
})

describe('useStructureEdit plan', () => {
  it('plans a debounced draft payload with the current columns echoed', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'type', 'varchar(80)')
    await vi.advanceTimersByTimeAsync(500)

    const payload = draftPayloadOf()
    expect(payload).toMatchObject({
      connection_id: 'c',
      // the snapshot is the diff base and the table's identity on the wire
      snapshot: { schema: 's', table: 't', primary_key: ['id'] },
    })
    expect(payload?.columns).toHaveLength(3)
    expect(payload?.columns[1]).toMatchObject({ origin: 'label', name: 'label', type: 'varchar(80)' })
    expect(payload?.columns[0]).toMatchObject({ origin: 'id', primary: true })
    expect(payload?.columns[1]).toMatchObject({ primary: false })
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
    expect(edit.planning.value).toBe(true) // the bar flags the stale plan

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
    edit.releasePlan() // a bare handle click: no mutation ever fired
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(0)
    expect(edit.planning.value).toBe(false)
    vi.useRealTimers()
  })

  it('holds off a replan scheduled right before the gesture', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    // An edit arms the debounced request; the handle takes hold before
    // it fires — the hold must keep the server quiet mid-gesture.
    edit.stageField(edit.draft.value[1].id, 'comment', 'x')
    edit.holdPlan()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(0)

    edit.releasePlan()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockedPlan).toHaveBeenCalledTimes(1)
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
    await vi.advanceTimersByTimeAsync(500) // the plan arrives before the review opens
    await edit.applyPlan(edit.plan.value!)

    expect(mockedApply.mock.calls.at(-1)?.[0]).toMatchObject({
      connection_id: 'c',
      confirm_hash: 'hash-1',
      snapshot: { schema: 's', table: 't' }, // the base the review diffed against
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

  it('refuses a draft that moved after the review — replans instead of sending', async () => {
    vi.useFakeTimers()
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'first')
    await vi.advanceTimersByTimeAsync(500) // the review's plan and its draft
    expect(edit.plan.value).not.toBeNull()
    expect(mockedPlan).toHaveBeenCalledTimes(1)

    edit.stageField(edit.draft.value[1].id, 'comment', 'second') // moved after the review
    await vi.advanceTimersByTimeAsync(0) // the watch's debounced replan schedules first — a real click lands later
    await expect(edit.applyPlan(edit.plan.value!)).resolves.toBeNull() // the refusal answers null
    expect(mockedApply).not.toHaveBeenCalled() // nothing is sent

    await vi.advanceTimersByTimeAsync(500) // the refusal's immediate replan
    expect(mockedPlan).toHaveBeenCalledTimes(2) // no debounced third call — the timer was cleared
    expect(edit.planError.value).toBeNull()
    vi.useRealTimers()
  })

  it('reload refetches and rebuilds the draft after an apply', async () => {
    const edit = await harness()
    edit.addColumn()
    mockedFetchColumns.mockResolvedValue([
      ...currentColumns,
      { name: 'fresh', type: 'int', nullable: true, is_primary: false, comment: '' },
    ] as never)
    await edit.reload()
    expect(edit.draft.value).toHaveLength(4)
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('a failed snapshot read degrades to browsing: the surface loads, the plan refuses', async () => {
    vi.useFakeTimers()
    mockedRead.mockRejectedValueOnce(new RpcError('driver.query_failed') as never)
    const edit = await harness()
    // The display reads stood: the grids are usable for reading.
    expect(edit.error.value).toBe('')
    expect(edit.draft.value).toHaveLength(3)
    expect(edit.snapshot.value).toBeNull()

    edit.stageField(edit.draft.value[1].id, 'comment', 'wording')
    await vi.advanceTimersByTimeAsync(500) // the debounced plan fires
    expect(mockedPlan).not.toHaveBeenCalled() // no snapshot to plan against
    expect(edit.planError.value?.code).toBe('structure.snapshot_missing')
    expect(edit.plan.value).toBeNull()
    vi.useRealTimers()
  })

  it('cancelApply aborts the in-flight run by its query id', async () => {
    vi.useFakeTimers()
    const { cancelQuery } = await import('@/api/query')
    const mockedCancel = vi.mocked(cancelQuery)
    let settleApply: ((value: never) => void) | undefined
    mockedApply.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleApply = resolve
        }),
    )
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'wording')
    await vi.advanceTimersByTimeAsync(500) // the plan arrives; apply replays its draft
    const pending = edit.applyPlan(edit.plan.value!)
    expect(edit.applying.value).toBe(true)

    await edit.cancelApply()
    const sentId = mockedApply.mock.calls.at(-1)?.[0]?.query_id
    expect(sentId).toBeTypeOf('string')
    expect(mockedCancel).toHaveBeenCalledWith(sentId)

    settleApply?.({ statuses: [], applied: 0 } as never)
    await pending
    expect(edit.applying.value).toBe(false)
    vi.useRealTimers()
  })
})

describe('useStructureEdit index staging', () => {
  /** A harness with a secondary index on the wire. */
  async function indexHarness() {
    mockedFetchColumns.mockResolvedValue(currentColumns as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [{ name: 'Comment', value: 'the table' }],
      indexes: [
        { name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' },
        {
          name: 'k_label',
          columns: ['label'],
          unique: false,
          kind: 'BTREE',
          parts: [{ column: 'label', prefix: 0, desc: false, expression: '' }],
        },
      ],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    return edit
  }

  it('stages the index draft from the current secondary indexes; PRIMARY excluded', async () => {
    const edit = await indexHarness()
    expect(edit.indexDraft.value).toHaveLength(1)
    expect(edit.indexDraft.value[0]).toMatchObject({ origin: 'k_label', name: 'k_label' })
    expect(edit.indexDraft.value[0].partsText).toBe('label')
    expect(edit.dirtyCount.value).toBe(0) // a clean draft, index grid included
  })

  it('plans an index edit: the staged parts ride the payload, untouched rows echo', async () => {
    vi.useFakeTimers()
    const edit = await indexHarness()
    edit.stageIndexField(edit.indexDraft.value[0].id, 'parts', '`label`(10) DESC')
    await vi.advanceTimersByTimeAsync(500)

    const payload = draftPayloadOf()
    expect(payload?.indexes).toHaveLength(1)
    expect(payload?.indexes?.[0]).toMatchObject({
      origin: 'k_label',
      name: 'k_label',
      parts: [{ column: 'label', prefix: 10, desc: true }],
    })
    vi.useRealTimers()
  })

  it('folds the staged kind to the wire word; unjudgeable text rides as-is', async () => {
    const edit = await indexHarness()
    edit.stageIndexField(edit.indexDraft.value[0].id, 'kind', ' HASH ')
    expect(edit.indexDraft.value[0].kind).toBe('hash')
    edit.stageIndexField(edit.indexDraft.value[0].id, 'kind', 'Not-A-Kind')
    expect(edit.indexDraft.value[0].kind).toBe('not-a-kind') // no client gate; the plan judges
  })

  it('counts index edits dirty and clears them on reset', async () => {
    const edit = await indexHarness()
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageIndexField(edit.indexDraft.value[0].id, 'comment', 'lookup')
    expect(edit.dirtyCount.value).toBe(1)
    edit.resetAll()
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('stages an index delete reversibly; a brand-new index leaves outright', async () => {
    const edit = await indexHarness()
    const rowId = edit.indexDraft.value[0].id
    edit.stageIndexDelete(rowId)
    expect(edit.indexDraft.value[0].deleted).toBe(true)
    expect(edit.dirtyCount.value).toBe(1) // the drop
    edit.unstageIndexDelete(rowId)
    expect(edit.dirtyCount.value).toBe(0)

    edit.addIndex()
    const added = edit.indexDraft.value[1]
    edit.stageIndexDelete(added.id)
    expect(edit.indexDraft.value).toHaveLength(1) // gone, not dimmed
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('derives a new index name from its key parts until the name is touched', async () => {
    const edit = await indexHarness()
    edit.addIndex()
    const added = edit.indexDraft.value[1]
    edit.stageIndexField(added.id, 'parts', 'user_id, created_at(10) DESC')
    expect(edit.indexDraft.value[1].name).toBe('idx_user_id_created_at')
    edit.stageIndexField(added.id, 'parts', 'user_id')
    expect(edit.indexDraft.value[1].name).toBe('idx_user_id') // re-derives while untouched
    edit.stageIndexField(added.id, 'name', 'k_custom')
    edit.stageIndexField(added.id, 'parts', 'user_id, slug')
    expect(edit.indexDraft.value[1].name).toBe('k_custom') // the touch retired the derivation
  })

  it('undo pops the last fields gesture; a comment typing run merges into one action', async () => {
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'a')
    edit.tableComment.value = 'one'
    edit.tableComment.value = 'one two' // the typing run merges into the tail action
    expect(edit.dirtyCount.value).toBe(2) // the cell + the merged comment run
    edit.undoFields()
    expect(edit.tableComment.value).toBe('the table') // the run leaves whole
    expect(edit.dirtyCount.value).toBe(1)
    edit.undoFields()
    expect(edit.dirtyCount.value).toBe(0)
  })

  it('redo re-applies the undone gesture; a rebuild clears both sides', async () => {
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'a')
    edit.undoFields()
    expect(edit.dirtyCount.value).toBe(0)
    expect(edit.canRedoFields.value).toBe(true)
    edit.redoFields()
    expect(edit.dirtyCount.value).toBe(1)
    edit.resetAll()
    expect(edit.canRedoFields.value).toBe(false)
  })

  it('redo replays each undone gesture in order — the first redo never trims the rest', async () => {
    const edit = await harness()
    edit.stageField(edit.draft.value[1].id, 'comment', 'one')
    edit.stageField(edit.draft.value[2].id, 'comment', 'two')
    edit.undoFields()
    edit.undoFields()
    expect(edit.dirtyCount.value).toBe(0)
    edit.redoFields()
    expect(edit.dirtyCount.value).toBe(1)
    edit.redoFields()
    expect(edit.dirtyCount.value).toBe(2)
    expect(edit.canRedoFields.value).toBe(false)
  })

  it('a comment merge over the tail spends the redo side like any commit', async () => {
    const edit = await harness()
    edit.tableComment.value = 'first'
    edit.stageField(edit.draft.value[1].id, 'comment', 'cell') // actions: [comment, cell]
    edit.undoFields() // redo: [cell]; the comment tail stays
    edit.tableComment.value = 'second' // the merge rewrites committed content
    expect(edit.canRedoFields.value).toBe(false)
  })

  it('undoIndexes pops the delete; a bracketed gesture lands as one action', async () => {
    const edit = await indexHarness()
    edit.stageIndexDelete(edit.indexDraft.value[0].id)
    expect(edit.dirtyCount.value).toBe(1)
    edit.undoIndexes()
    expect(edit.dirtyCount.value).toBe(0)

    edit.beginGesture('index')
    edit.addIndex()
    edit.stageIndexField(edit.indexDraft.value[1].id, 'comment', 'x')
    edit.endGesture('index')
    expect(edit.dirtyCount.value).toBe(1) // the new row alone makes up one action
    edit.undoIndexes()
    expect(edit.indexDraft.value).toHaveLength(1)
    expect(edit.canUndoIndexes.value).toBe(false)
  })
})

describe('useStructureEdit foreign key staging', () => {
  /** A harness with one existing foreign key constraint on the wire. */
  async function fkHarness() {
    mockedFetchColumns.mockResolvedValue(currentColumns as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [],
      indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
      foreign_key_constraints: [
        {
          name: 'fk_label',
          columns: ['label'],
          ref_table: 'other',
          ref_columns: ['id'],
          on_update: 'NO ACTION',
          on_delete: 'NO ACTION',
        },
      ],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    return edit
  }

  it('stages the fk draft from the current constraint aggregates', async () => {
    const edit = await fkHarness()
    expect(edit.fkDraft.value).toHaveLength(1)
    expect(edit.fkDraft.value[0]).toMatchObject({
      origin: 'fk_label',
      name: 'fk_label',
      columns: ['label'],
      referenceText: 'other(id)',
      onUpdate: '',
      onDelete: '',
    })
    expect(edit.dirtyCount.value).toBe(0) // a clean draft, fk section included
  })

  it('plans a fk edit: the staged reference and actions ride the payload', async () => {
    vi.useFakeTimers()
    const edit = await fkHarness()
    edit.stageForeignKeyField(edit.fkDraft.value[0].id, 'reference', 'other(tenant_id)')
    edit.stageForeignKeyField(edit.fkDraft.value[0].id, 'on_delete', 'CASCADE')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockedPlan.mock.calls.length).toBeGreaterThan(0)
    expect(edit.fkChanges.value.length).toBeGreaterThan(0) // the diff saw the edit
    const payload = draftPayloadOf()
    expect(payload?.foreign_keys).toHaveLength(1)
    expect(payload?.foreign_keys?.[0]).toMatchObject({
      origin: 'fk_label',
      name: 'fk_label',
      columns: ['label'],
      ref_table: 'other',
      ref_columns: ['tenant_id'],
      on_update: '',
      on_delete: 'cascade',
    })
    vi.useRealTimers()
  })

  it('folds an unparsable reference through as raw text for the plan to judge', async () => {
    vi.useFakeTimers()
    const edit = await fkHarness()
    edit.stageForeignKeyField(edit.fkDraft.value[0].id, 'reference', 'not a reference')
    await vi.advanceTimersByTimeAsync(500)
    expect(draftPayloadOf()?.foreign_keys?.[0]?.ref_table).toBe('not a reference')
    expect(draftPayloadOf()?.foreign_keys?.[0]?.ref_columns).toEqual([])
    vi.useRealTimers()
  })

  it('suggests a foreign key name from its columns and reference until the name is touched', async () => {
    const edit = await fkHarness()
    edit.addForeignKey()
    const added = edit.fkDraft.value[1]
    edit.stageForeignKeyField(added.id, 'columns', ['customer_id'])
    expect(edit.fkDraft.value[1].name).toBe('') // the reference is still missing
    edit.stageForeignKeyField(added.id, 'reference', 'customers(id)')
    expect(edit.fkDraft.value[1].name).toBe('fk_customers_customer_id')
    edit.stageForeignKeyField(added.id, 'columns', ['customer_id', 'tenant_id'])
    expect(edit.fkDraft.value[1].name).toBe('fk_customers_customer_id_tenant_id')
    edit.stageForeignKeyField(added.id, 'name', 'fk_custom')
    edit.stageForeignKeyField(added.id, 'reference', 'customers2(id)')
    expect(edit.fkDraft.value[1].name).toBe('fk_custom') // the touch retired the suggestion
  })

  it('counts fk edits dirty; undo pops the gesture; a delete is reversible', async () => {
    const edit = await fkHarness()
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageForeignKeyField(edit.fkDraft.value[0].id, 'name', 'fk_renamed')
    expect(edit.dirtyCount.value).toBe(1)
    edit.undoForeignKeys()
    expect(edit.fkDraft.value[0].name).toBe('fk_label')
    expect(edit.canUndoForeignKeys.value).toBe(false)

    edit.stageForeignKeyDelete(edit.fkDraft.value[0].id)
    expect(edit.fkDraft.value[0].deleted).toBe(true)
    expect(edit.dirtyCount.value).toBe(1)
    edit.unstageForeignKeyDelete(edit.fkDraft.value[0].id)
    expect(edit.dirtyCount.value).toBe(0)

    const added = edit.addForeignKey()
    expect(edit.fkDraft.value).toHaveLength(2)
    edit.stageForeignKeyDelete(added.id)
    expect(edit.fkDraft.value).toHaveLength(1) // a brand-new row leaves outright
  })

  it('the untouched actions stay empty on the draft and the payload (the current value carries)', async () => {
    vi.useFakeTimers()
    const edit = await fkHarness()
    edit.stageForeignKeyField(edit.fkDraft.value[0].id, 'name', 'fk_renamed')
    await vi.advanceTimersByTimeAsync(500)
    expect(edit.fkDraft.value[0].onUpdate).toBe('')
    expect(draftPayloadOf()?.foreign_keys?.[0]?.on_update).toBe('')
    vi.useRealTimers()
  })
})

describe('useStructureEdit check staging', () => {
  /** A harness with one existing check constraint on the wire. */
  async function checkHarness() {
    mockedFetchColumns.mockResolvedValue(currentColumns as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [],
      indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
      check_constraints: [
        {
          name: 'orders_chk_1',
          expression: '`total` >= 0',
          enforced: true,
        },
      ],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    return edit
  }

  it('stages the check draft from the current constraints', async () => {
    const edit = await checkHarness()
    expect(edit.checkDraft.value).toHaveLength(1)
    expect(edit.checkDraft.value[0]).toMatchObject({
      origin: 'orders_chk_1',
      name: 'orders_chk_1',
      expression: '`total` >= 0',
      enforced: null,
    })
    expect(edit.dirtyCount.value).toBe(0) // a clean draft, checks section included
  })

  it('plans a check edit: the condition and the enforced flip ride the payload', async () => {
    vi.useFakeTimers()
    const edit = await checkHarness()
    edit.stageCheckField(edit.checkDraft.value[0].id, 'expression', '  `total` > 0  ')
    edit.stageCheckField(edit.checkDraft.value[0].id, 'enforced', false)
    await vi.advanceTimersByTimeAsync(500)

    expect(mockedPlan.mock.calls.length).toBeGreaterThan(0)
    expect(edit.checkChanges.value.length).toBeGreaterThan(0) // the diff saw the edit
    const payload = draftPayloadOf()
    expect(payload?.checks).toHaveLength(1)
    expect(payload?.checks?.[0]).toMatchObject({
      origin: 'orders_chk_1',
      name: 'orders_chk_1',
      expression: '`total` > 0', // the payload trims, the mark diff compares trimmed
      enforced: false,
    })
    vi.useRealTimers()
  })

  it('an untouched enforced stays absent on the payload (the three-state pointer)', async () => {
    vi.useFakeTimers()
    const edit = await checkHarness()
    edit.stageCheckField(edit.checkDraft.value[0].id, 'name', 'orders_chk_2')
    await vi.advanceTimersByTimeAsync(500)
    expect(edit.checkDraft.value[0].enforced).toBeNull()
    expect(draftPayloadOf()?.checks?.[0]?.enforced).toBeUndefined()
    vi.useRealTimers()
  })

  it('names a new check row past the names in use', async () => {
    const edit = await checkHarness()
    edit.addCheck()
    expect(edit.checkDraft.value[1].name).toBe('t_chk_1')
    edit.addCheck()
    expect(edit.checkDraft.value[2].name).toBe('t_chk_2') // the staged first add holds chk_1
  })

  it('counts check edits dirty; undo pops the gesture; a delete is reversible', async () => {
    const edit = await checkHarness()
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageCheckField(edit.checkDraft.value[0].id, 'enforced', false)
    expect(edit.dirtyCount.value).toBe(1)
    edit.undoChecks()
    expect(edit.checkDraft.value[0].enforced).toBeNull()
    expect(edit.canUndoChecks.value).toBe(false)

    edit.stageCheckDelete(edit.checkDraft.value[0].id)
    expect(edit.checkDraft.value[0].deleted).toBe(true)
    expect(edit.dirtyCount.value).toBe(1)
    edit.unstageCheckDelete(edit.checkDraft.value[0].id)
    expect(edit.dirtyCount.value).toBe(0)

    const added = edit.addCheck()
    expect(edit.checkDraft.value).toHaveLength(2)
    edit.stageCheckDelete(added.id)
    expect(edit.checkDraft.value).toHaveLength(1) // a brand-new row leaves outright
  })

  it('unstaging the enforced flip returns to the untouched word', async () => {
    const edit = await checkHarness()
    edit.stageCheckField(edit.checkDraft.value[0].id, 'enforced', false)
    expect(edit.unstageCheckField(edit.checkDraft.value[0].id, 'enforced')).toBe(true)
    expect(edit.checkDraft.value[0].enforced).toBeNull()
  })
})

describe('useStructureEdit trigger staging', () => {
  /** A harness with one existing trigger on the wire. */
  async function triggerHarness() {
    mockedFetchColumns.mockResolvedValue(currentColumns as never)
    mockedFetchTableInfo.mockResolvedValue({
      properties: [],
      indexes: [{ name: 'PRIMARY', columns: ['id'], unique: true, kind: 'BTREE' }],
      triggers: [
        {
          name: 'orders_trg_1',
          timing: 'BEFORE',
          event: 'INSERT',
          body: 'SET NEW.total = 0',
        },
      ],
    } as never)
    scope = effectScope()
    const edit = scope.run(() => useStructureEdit({ connectionId: 'c', schema: 's', table: 't' }))!
    await edit.load()
    return edit
  }

  it('stages the trigger draft from the current triggers', async () => {
    const edit = await triggerHarness()
    expect(edit.triggerDraft.value).toHaveLength(1)
    expect(edit.triggerDraft.value[0]).toMatchObject({
      origin: 'orders_trg_1',
      name: 'orders_trg_1',
      timing: 'BEFORE',
      event: 'INSERT',
      body: 'SET NEW.total = 0',
    })
    expect(edit.dirtyCount.value).toBe(0) // a clean draft, triggers section included
  })

  it('plans a trigger edit: the body and the rename ride the payload trimmed', async () => {
    vi.useFakeTimers()
    const edit = await triggerHarness()
    edit.stageTriggerField(edit.triggerDraft.value[0].id, 'body', '  SET NEW.total = 1  ')
    edit.stageTriggerField(edit.triggerDraft.value[0].id, 'name', 'orders_trg_2')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockedPlan.mock.calls.length).toBeGreaterThan(0)
    expect(edit.triggerChanges.value.length).toBeGreaterThan(0) // the diff saw the edit
    const payload = draftPayloadOf()
    expect(payload?.triggers).toHaveLength(1)
    expect(payload?.triggers?.[0]).toMatchObject({
      origin: 'orders_trg_1',
      name: 'orders_trg_2',
      timing: 'BEFORE',
      event: 'INSERT',
      body: 'SET NEW.total = 1', // the payload trims, the mark diff compares trimmed
    })
    vi.useRealTimers()
  })

  it('timing and event stage the canonical upper words', async () => {
    const edit = await triggerHarness()
    edit.stageTriggerField(edit.triggerDraft.value[0].id, 'timing', '  after  ')
    expect(edit.triggerDraft.value[0].timing).toBe('AFTER')
    edit.stageTriggerField(edit.triggerDraft.value[0].id, 'event', 'update')
    expect(edit.triggerDraft.value[0].event).toBe('UPDATE')
  })

  it('suggests a trigger name from its timing and event until the name is touched', async () => {
    const edit = await triggerHarness()
    edit.addTrigger()
    const added = edit.triggerDraft.value[1]
    edit.stageTriggerField(added.id, 'timing', 'BEFORE')
    expect(edit.triggerDraft.value[1].name).toBe('') // the event is still missing
    edit.stageTriggerField(added.id, 'event', 'INSERT')
    expect(edit.triggerDraft.value[1].name).toBe('trg_before_insert')
    edit.stageTriggerField(added.id, 'name', 'trg_custom')
    edit.stageTriggerField(added.id, 'event', 'UPDATE')
    expect(edit.triggerDraft.value[1].name).toBe('trg_custom') // the touch retired the suggestion
  })

  it('counts trigger edits dirty; undo pops the gesture; a delete is reversible', async () => {
    const edit = await triggerHarness()
    expect(edit.dirtyCount.value).toBe(0)
    edit.stageTriggerField(edit.triggerDraft.value[0].id, 'body', 'SET NEW.total = 9')
    expect(edit.dirtyCount.value).toBe(1)
    edit.undoTriggers()
    expect(edit.triggerDraft.value[0].body).toBe('SET NEW.total = 0')
    expect(edit.canUndoTriggers.value).toBe(false)

    edit.stageTriggerDelete(edit.triggerDraft.value[0].id)
    expect(edit.triggerDraft.value[0].deleted).toBe(true)
    expect(edit.dirtyCount.value).toBe(1)
    edit.unstageTriggerDelete(edit.triggerDraft.value[0].id)
    expect(edit.dirtyCount.value).toBe(0)

    const added = edit.addTrigger()
    expect(edit.triggerDraft.value).toHaveLength(2)
    edit.stageTriggerDelete(added.id)
    expect(edit.triggerDraft.value).toHaveLength(1) // a brand-new row leaves outright
  })

  it('unstaging each field returns the current text', async () => {
    const edit = await triggerHarness()
    const row = edit.triggerDraft.value[0]
    edit.stageTriggerField(row.id, 'name', 'renamed')
    edit.stageTriggerField(row.id, 'timing', 'AFTER')
    edit.stageTriggerField(row.id, 'event', 'UPDATE')
    edit.stageTriggerField(row.id, 'body', 'SET NEW.total = 9')
    for (const field of ['name', 'timing', 'event', 'body'] as const) {
      expect(edit.unstageTriggerField(row.id, field)).toBe(true)
    }
    expect(edit.triggerDraft.value[0]).toMatchObject({
      name: 'orders_trg_1',
      timing: 'BEFORE',
      event: 'INSERT',
      body: 'SET NEW.total = 0',
    })
  })
})
