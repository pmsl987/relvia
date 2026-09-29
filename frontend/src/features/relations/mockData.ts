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
      { name: 'user_id', isPrimary: true },
      { name: 'phone', isPrimary: false },
      { name: 'username', isPrimary: false },
      { name: 'device_id', isPrimary: false },
      { name: 'status', isPrimary: false },
      { name: 'created_at', isPrimary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'orders',
    columns: [
      { name: 'order_id', isPrimary: true },
      { name: 'user_id', isPrimary: false },
      { name: 'amount', isPrimary: false },
      { name: 'status', isPrimary: false },
      { name: 'created_at', isPrimary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'payments',
    columns: [
      { name: 'payment_id', isPrimary: true },
      { name: 'order_id', isPrimary: false },
      { name: 'method', isPrimary: false },
      { name: 'paid_at', isPrimary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'devices',
    columns: [
      { name: 'device_id', isPrimary: true },
      { name: 'device_name', isPrimary: false },
      { name: 'os', isPrimary: false },
    ],
  },
  {
    schema: 'shop',
    name: 'login_logs',
    columns: [
      { name: 'log_id', isPrimary: true },
      { name: 'user_id', isPrimary: false },
      { name: 'ip', isPrimary: false },
      { name: 'login_at', isPrimary: false },
    ],
  },
]

/** Declared FKs of the mock schema (information_schema would return these). */
export const MOCK_DECLARED_FKS: Record<string, DeclaredFK[]> = {
  'shop.orders': [
    { fromColumn: 'user_id', toSchema: 'shop', toTable: 'users', toColumn: 'user_id' },
  ],
  'shop.payments': [
    { fromColumn: 'order_id', toSchema: 'shop', toTable: 'orders', toColumn: 'order_id' },
  ],
}

let nextMockId = 1

export function newRelationId(): string {
  return `rel-${nextMockId++}`
}

export const initialMockRelations: Relation[] = [
  {
    id: 'rel-seed-1',
    connectionId: MOCK_CONNECTION.id,
    fromSchema: 'shop',
    fromTable: 'users',
    fromColumn: 'device_id',
    toSchema: 'shop',
    toTable: 'devices',
    toColumn: 'device_id',
    type: 'N:N',
    name: '绑定设备',
    note: '',
  },
  {
    id: 'rel-seed-stale',
    connectionId: MOCK_CONNECTION.id,
    fromSchema: 'shop',
    fromTable: 'users',
    fromColumn: 'legacy_ref',
    toSchema: 'shop',
    toTable: 'removed_table',
    toColumn: 'id',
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
  existing: { column: string; toTable: string }[],
): { fromColumn: string; toTable: string; toColumn: string; type: RelationType }[] {
  const candidates: { fromColumn: string; toTable: string; toColumn: string; type: RelationType }[] = []
  for (const column of table.columns) {
    if (column.isPrimary || !column.name.endsWith('_id')) continue
    const stem = column.name.slice(0, -3) // 'user' from 'user_id'
    const target =
      allTables.find((candidate) => candidate.schema === table.schema && candidate.name === stem) ??
      allTables.find(
        (candidate) => candidate.schema === table.schema && candidate.name === `${stem}s`,
      )
    if (!target) continue
    const primaryKey = target.columns.find((meta) => meta.isPrimary)
    if (!primaryKey) continue
    const duplicate = existing.some((edge) => edge.column === column.name && edge.toTable === target.name)
    if (duplicate) continue
    candidates.push({
      fromColumn: column.name,
      toTable: target.name,
      toColumn: primaryKey.name,
      type: '1:N',
    })
  }
  return candidates
}
