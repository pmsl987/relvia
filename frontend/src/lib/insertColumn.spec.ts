import { describe, expect, it, vi } from 'vitest'

import { stageInsertText } from './insertColumn'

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
