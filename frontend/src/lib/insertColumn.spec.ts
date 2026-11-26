import { describe, expect, it, vi } from 'vitest'

import { insertSeed, stageInsertText } from './insertColumn'

describe('insertSeed', () => {
  const noon = new Date(2026, 10, 21, 12, 34, 56)

  it('seeds temporal columns with no declared default from the local now', () => {
    expect(
      insertSeed(
        [
          { name: 'created_at', type: 'datetime', nullable: false, insert_required: true },
          { name: 'day', type: 'date', nullable: true },
        ],
        noon,
      ),
    ).toEqual([
      { column: 'created_at', value: '2026-11-21 12:34:56' },
      { column: 'day', value: '2026-11-21' },
    ])
  })

  it('leaves a declared default alone — prefilling would hide the omission', () => {
    expect(
      insertSeed(
        [
          { name: 'ts', type: 'datetime', nullable: true, default: 'CURRENT_TIMESTAMP' },
          { name: 'status', type: 'varchar(20)', nullable: false, default: 'active' },
        ],
        noon,
      ),
    ).toEqual([])
  })

  it('never seeds a generated column — the server computes it and rejects a value', () => {
    expect(
      insertSeed(
        [
          {
            name: 'event_date',
            type: 'date',
            nullable: true,
            extra: 'VIRTUAL GENERATED',
          },
        ],
        noon,
      ),
    ).toEqual([])
  })
})

describe('stageInsertText', () => {
  const columns = [
    { name: 'name', type: 'varchar(50)' },
    { name: 'age', type: 'int' },
    { name: 'note', type: 'text' },
  ]

  function harness() {
    return {
      stageInsertCell: vi.fn(),
      unstageInsertCell: vi.fn(),
    }
  }

  it('stages non-empty text as-is', () => {
    const staging = harness()
    stageInsertText(staging, columns, 'r1', 'name', 'alice')
    expect(staging.stageInsertCell).toHaveBeenCalledWith('r1', 'name', 'alice')
    expect(staging.unstageInsertCell).not.toHaveBeenCalled()
  })

  it('stages a real empty string on string columns (NOT NULL DEFAULT \'\' convention)', () => {
    const staging = harness()
    stageInsertText(staging, columns, 'r1', 'name', '')
    expect(staging.stageInsertCell).toHaveBeenCalledWith('r1', 'name', '')
  })

  it('unstages a cleared non-string column — the server default applies', () => {
    const staging = harness()
    stageInsertText(staging, columns, 'r1', 'age', '')
    expect(staging.unstageInsertCell).toHaveBeenCalledWith('r1', 'age')
    expect(staging.stageInsertCell).not.toHaveBeenCalled()
  })

  it('treats text types as string columns', () => {
    const staging = harness()
    stageInsertText(staging, columns, 'r1', 'note', '')
    expect(staging.stageInsertCell).toHaveBeenCalledWith('r1', 'note', '')
  })
})
