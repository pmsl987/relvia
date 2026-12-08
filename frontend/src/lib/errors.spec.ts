import { describe, expect, it, vi } from 'vitest'
import { RpcError } from '@/api/rpc'

// i18n reads localStorage and the browser locale at module load; the
// stubs must stand before ./errors (and through it i18n) imports.
vi.stubGlobal('navigator', { language: 'en' })
vi.stubGlobal('localStorage', { getItem: () => null })

const { structurePlanErrorMessage, structurePlanErrorTab } = await import('./errors')

describe('structurePlanErrorTab attribution', () => {
  const cases: Array<[string, Record<string, unknown>, string | null]> = [
    // the shared value_invalid gate: the params carry the only marker
    ['value_invalid + column', { reason_code: 'value_invalid', column: 'c', field: 'charset' }, 'fields'],
    ['value_invalid + check expression', { reason_code: 'value_invalid', field: 'check_expression' }, 'checks'],
    ['value_invalid + index expression', { reason_code: 'value_invalid', index: 'i', field: 'index_expression' }, 'indexes'],
    ['value_invalid alone', { reason_code: 'value_invalid', field: 'on_update' }, null],
    // domain prefixes
    ['index code', { reason_code: 'index_name_exists', index: 'i' }, 'indexes'],
    ['constraint code', { reason_code: 'constraint_column_missing' }, 'foreignKeys'],
    ['reference code', { reason_code: 'reference_table_missing' }, 'foreignKeys'],
    ['check code', { reason_code: 'check_name_exists' }, 'checks'],
    ['trigger code', { reason_code: 'trigger_body_empty' }, 'triggers'],
    ['action code', { reason_code: 'action_invalid' }, 'foreignKeys'],
    // generic column-domain prefixes must not swallow the domain ones
    ['generic name code', { reason_code: 'name_exists', column: 'c' }, 'fields'],
    ['generic origin code', { reason_code: 'origin_missing', column: 'c' }, 'fields'],
    ['type code', { reason_code: 'type_invalid', type: 'enum(2)' }, 'fields'],
    ['table-option code', { reason_code: 'table_collation_mismatch' }, 'options'],
    ['engine code', { reason_code: 'engine_unsupported' }, 'options'],
    // snapshot-level and unknown codes stay unattributed
    ['snapshot-level code', { reason_code: 'table_missing' }, null],
    ['unknown code', { reason_code: 'future_code' }, null],
    ['no reason code', {}, null],
  ]
  for (const [name, params, want] of cases) {
    it(name, () => {
      expect(structurePlanErrorTab(new RpcError('structure.plan_conflict', params))).toBe(want)
    })
  }
})

describe('structurePlanErrorMessage tab label', () => {
  it('a placeable refusal leads with its tab name', () => {
    const error = new RpcError('structure.plan_conflict', {
      reason_code: 'index_name_exists',
      index: 'idx_a',
    })
    const message = structurePlanErrorMessage(error)
    expect(message.startsWith('Indexes · ') || message.startsWith('索引 · ')).toBe(true)
    expect(message).toContain('idx_a')
  })

  it('an unattributable refusal shows its message bare', () => {
    const error = new RpcError('structure.plan_failed', { reason_code: 'table_missing' })
    expect(structurePlanErrorMessage(error)).not.toContain(' · ')
  })
})
