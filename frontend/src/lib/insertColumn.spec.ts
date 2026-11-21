import { describe, expect, it } from 'vitest'

import { insertSeed } from './insertColumn'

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
})
