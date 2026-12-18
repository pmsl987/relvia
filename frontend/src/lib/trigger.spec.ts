import { describe, expect, it } from 'vitest'
import { diffTriggers, type StructureDraftTrigger } from './triggerDiff'
import { triggerRowValues, TRIGGER_SELECTION_CLEAR_TEXT, TRIGGER_TEXT_COLUMNS } from './triggerGridColumns'
import type { TriggerMeta } from '@/api/metadata'

function draftRow(overrides: Partial<StructureDraftTrigger> = {}): StructureDraftTrigger {
  return {
    id: 1,
    origin: 'orders_trg_1',
    name: 'orders_trg_1',
    timing: 'BEFORE',
    event: 'INSERT',
    body: 'SET NEW.total = 0',
    ...overrides,
  }
}

function currentRow(overrides: Partial<TriggerMeta> = {}): TriggerMeta {
  return {
    name: 'orders_trg_1',
    timing: 'BEFORE',
    event: 'INSERT',
    body: 'SET NEW.total = 0',
    ...overrides,
  }
}

describe('diffTriggers', () => {
  it('an untouched row renders nothing; a dropped current name is a drop', () => {
    expect(diffTriggers([currentRow()], [draftRow()])).toEqual([])
    expect(diffTriggers([currentRow()], [])).toEqual([{ kind: 'drop', origin: 'orders_trg_1' }])
  })

  it('a new row is an add; any field change is a redefine naming the fields', () => {
    expect(diffTriggers([], [draftRow({ origin: null })])).toEqual([
      { kind: 'add', trigger: expect.objectContaining({ name: 'orders_trg_1' }) },
    ])
    const changes = diffTriggers([currentRow()], [draftRow({ body: 'SET NEW.total = 1' })])
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'redefine', fields: ['body'] })
  })

  it('the words compare case-insensitively — a re-spelled word is not an edit', () => {
    expect(diffTriggers([currentRow()], [draftRow({ timing: 'before', event: 'insert' })])).toEqual([])
    expect(diffTriggers([currentRow()], [draftRow({ timing: 'AFTER' })])).toHaveLength(1)
    expect(diffTriggers([currentRow()], [draftRow({ event: 'UPDATE' })]).at(0)).toMatchObject({
      fields: ['event'],
    })
  })

  it('the body compares by its trimmed text', () => {
    expect(diffTriggers([currentRow()], [draftRow({ body: '  SET NEW.total = 0  ' })])).toEqual([])
    expect(diffTriggers([currentRow()], [draftRow({ body: 'SET NEW.total = 2' })])).toHaveLength(1)
  })

  it('a rename and a body change land as one redefine naming both fields', () => {
    const changes = diffTriggers(
      [currentRow()],
      [draftRow({ name: 'orders_trg_2', body: 'SET NEW.total = 1' })],
    )
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ kind: 'redefine', fields: ['name', 'body'] })
  })
})

describe('triggerGridColumns', () => {
  it('all four columns carry text verbs; only Definition has a clear word', () => {
    expect(Object.keys(TRIGGER_TEXT_COLUMNS).sort()).toEqual(['Definition', 'Event', 'Name', 'Timing'])
    expect(Object.keys(TRIGGER_SELECTION_CLEAR_TEXT)).toEqual(['Definition'])
  })

  it('the row values sit slot-aligned to the spec order', () => {
    expect(triggerRowValues(draftRow())).toEqual([
      'orders_trg_1',
      'BEFORE',
      'INSERT',
      'SET NEW.total = 0',
    ])
  })
})
