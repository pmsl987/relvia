import { describe, expect, it } from 'vitest'
import {
  suggestCheckName,
  suggestForeignKeyName,
  suggestIndexName,
  suggestTriggerName,
} from './nameSuggestions'

describe('suggestIndexName', () => {
  it('joins the plain column names under the idx_ prefix', () => {
    expect(suggestIndexName('user_id, created_at(10) DESC')).toBe('idx_user_id_created_at')
    expect(suggestIndexName('slug')).toBe('idx_slug')
  })

  it('suggests nothing for expression-only parts', () => {
    expect(suggestIndexName('lower(`name`)')).toBe('')
    expect(suggestIndexName('')).toBe('')
  })
})

describe('suggestForeignKeyName', () => {
  it('leads with the referenced table, then the local columns', () => {
    expect(suggestForeignKeyName(['customer_id'], 'customers(id)')).toBe('fk_customers_customer_id')
    expect(suggestForeignKeyName(['a', 'b'], 't(x, y)')).toBe('fk_t_a_b')
  })

  it('reads a bare table reference and strips quoting', () => {
    expect(suggestForeignKeyName(['id'], '`customers`')).toBe('fk_customers_id')
  })

  it('suggests nothing while material is missing', () => {
    expect(suggestForeignKeyName([], 'customers(id)')).toBe('')
    expect(suggestForeignKeyName(['customer_id'], '')).toBe('')
  })
})

describe('suggestCheckName', () => {
  it('numbers past the names already in use', () => {
    expect(suggestCheckName('users', ['users_chk_1', 'users_chk_2'])).toBe('users_chk_3')
  })

  it('reuses a number a dropped row freed', () => {
    expect(suggestCheckName('users', ['users_chk_1', 'users_chk_3'])).toBe('users_chk_2')
  })

  it('suggests nothing without a table', () => {
    expect(suggestCheckName('', [])).toBe('')
  })
})

describe('suggestTriggerName', () => {
  it('joins the timing and the event under the trg_ prefix', () => {
    expect(suggestTriggerName('BEFORE', 'INSERT')).toBe('trg_before_insert')
    expect(suggestTriggerName('after', 'update')).toBe('trg_after_update')
  })

  it('suggests nothing until both words are staged', () => {
    expect(suggestTriggerName('BEFORE', '')).toBe('')
    expect(suggestTriggerName('', 'INSERT')).toBe('')
  })
})
