/**
 * Mock data + api boundary for the relations interaction prototype.
 * Swap this module's internals for the real rpc layer in 1.7a; the
 * exported shapes (relationTypes.ts) are the contract.
 */
import type { DeclaredFK, MetaTable, Relation, RelationType } from './relationTypes'

export const MOCK_CONNECTION = { id: 'mock-conn', name: 'lcsa' }

export const MOCK_TABLES: MetaTable[] = [
  {
    schema: 'shop',
    name: 'users',
    columns: [
      { name: 'user_id', is_primary: true },
      { name: 'phone', is_primary: false },
      { name: 'username', is_primary: false },
      { name: 'device_id', is_primary: false },
      { name: 'status', is_primary: false },
      { name: 'created_at', is_primary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'orders',
    columns: [
      { name: 'order_id', is_primary: true },
      { name: 'user_id', is_primary: false },
      { name: 'amount', is_primary: false },
      { name: 'status', is_primary: false },
      { name: 'created_at', is_primary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'payments',
    columns: [
      { name: 'payment_id', is_primary: true },
      { name: 'order_id', is_primary: false },
      { name: 'method', is_primary: false },
      { name: 'paid_at', is_primary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'devices',
    columns: [
      { name: 'device_id', is_primary: true },
      { name: 'device_name', is_primary: false },
      { name: 'os', is_primary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'login_logs',
    columns: [
      { name: 'log_id', is_primary: true },
      { name: 'user_id', is_primary: false },
      { name: 'ip', is_primary: false },
      { name: 'login_at', is_primary: false },
    ],
  },
]

/** Declared FKs of the mock schema (information_schema would return these). */
export const MOCK_DECLARED_FKS: Record<string, DeclaredFK[]> = {
  'shop.orders': [
    { from_column: 'user_id', to_schema: 'shop', to_table: 'users', to_column: 'user_id' },
  ],
  'shop.payments': [
    { from_column: 'order_id', to_schema: 'shop', to_table: 'orders', to_column: 'order_id' },
  ],
}

let nextMockId = 1

export function newRelationId(): string {
  return `rel-${nextMockId++}`
}

export const initialMockRelations: Relation[] = [
  {
    id: 'rel-seed-1',
    connection_id: MOCK_CONNECTION.id,
    from_schema: 'shop',
    from_table: 'users',
    from_column: 'device_id',
    to_schema: 'shop',
    to_table: 'devices',
    to_column: 'device_id',
    type: 'N:N',
    name: '绑定设备',
    note: '',
  },
  {
    id: 'rel-seed-stale',
    connection_id: MOCK_CONNECTION.id,
    from_schema: 'shop',
    from_table: 'users',
    from_column: 'legacy_ref',
    to_schema: 'shop',
    to_table: 'removed_table',
    to_column: 'id',
    type: '1:N',
    name: '',
    note: '演示失效边：目标表已不存在',
  },
]

/**
 * Inference heuristic (v1): columns named `xxx_id` pointing at a table
 * named `xxx` (or `xxx` + plural) map to that table's primary key.
 * Returns candidates not already covered by existing edges.
 */
export function inferCandidates(
  table: MetaTable,
  allTables: MetaTable[],
  existing: { column: string; to_table: string }[],
): { from_column: string; to_table: string; to_column: string; type: RelationType }[] {
  const candidates: { from_column: string; to_table: string; to_column: string; type: RelationType }[] = []
  for (const column of table.columns) {
    if (column.is_primary || !column.name.endsWith('_id')) continue
    const stem = column.name.slice(0, -3) // 'user' from 'user_id'
    const target =
      allTables.find((candidate) => candidate.schema === table.schema && candidate.name === stem) ??
      allTables.find(
        (candidate) => candidate.schema === table.schema && candidate.name === `${stem}s`,
      )
    if (!target) continue
    const primaryKey = target.columns.find((meta) => meta.is_primary)
    if (!primaryKey) continue
    const duplicate = existing.some((edge) => edge.column === column.name && edge.to_table === target.name)
    if (duplicate) continue
    candidates.push({
      from_column: column.name,
      to_table: target.name,
      to_column: primaryKey.name,
      type: '1:N',
    })
  }
  return candidates
}
