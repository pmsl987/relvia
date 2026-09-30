/**
 * Stress test data generator: realistic schema topology.
 * Hub tables (referenced by many) + leaf tables (reference few).
 * No duplicate edges between manual relations and declared FKs.
 */
import type { MetaTable, Relation, RelationType } from './relationTypes'

function mulberry32(seed: number) {
  return function () {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface StressData {
  tables: MetaTable[]
  relations: Relation[]
  declaredFks: Record<string, { from_column: string; to_schema: string; to_table: string; to_column: string }[]>
}

export function generateStressData(
  tableCount: number,
  columnsPerTable: number,
  relationCount: number,
): StressData {
  const rand = mulberry32(42)
  const tables: MetaTable[] = []
  const relations: Relation[] = []
  const declaredFks: Record<
    string,
    { from_column: string; to_schema: string; to_table: string; to_column: string }[]
  > = {}
  let relationId = 0

  // Generate tables with realistic column names
  const columnNames = [
    'id', 'name', 'status', 'created_at', 'updated_at',
    'amount', 'type', 'ref_id', 'parent_id', 'owner_id',
  ]
  for (let i = 0; i < tableCount; i++) {
    const columns = Array.from({ length: columnsPerTable }, (_, ci) => ({
      name: ci < columnNames.length
        ? ci === 0 ? columnNames[ci] : `${columnNames[ci]}_${i}`
        : `col_${ci}_tbl_${i}`,
      is_primary: ci === 0,
    }))
    tables.push({ schema: 'stress', name: `t_${String(i).padStart(3, '0')}`, columns })
  }

  // Realistic topology: first 3 tables are hubs (referenced by many).
  // Each connection is EITHER a manual relation OR a declared FK, not both.
  const hubCount = Math.max(1, Math.floor(tableCount / 10))
  const usedConnections = new Set<string>()

  for (let i = 0; i < relationCount; i++) {
    const fromIdx = hubCount + Math.floor(rand() * (tableCount - hubCount))
    const toIdx = Math.floor(rand() * hubCount) // point to a hub
    if (fromIdx === toIdx) continue

    const fromTable = tables[fromIdx]
    const toTable = tables[toIdx]
    const connKey = `${fromTable.name}->${toTable.name}`
    if (usedConnections.has(connKey)) continue
    usedConnections.add(connKey)

    const from_column = fromTable.columns[1 + Math.floor(rand() * (columnsPerTable - 1))]?.name ?? 'col_1'
    const to_column = toTable.columns[0]?.name ?? 'id'
    const types: RelationType[] = ['1:N', '1:N', '1:N', '1:1', 'N:N'] // weighted toward 1:N
    const type = types[Math.floor(rand() * types.length)]

    const isDeclaredFk = rand() < 0.6 // 60% declared, 40% manual
    if (isDeclaredFk) {
      const key = `stress.${fromTable.name}`
      ;(declaredFks[key] ??= []).push({
        from_column: from_column,
        to_schema: 'stress',
        to_table: toTable.name,
        to_column,
      })
    } else {
      relations.push({
        id: `rel-${++relationId}`,
        connection_id: 'stress-conn',
        from_schema: 'stress',
        from_table: fromTable.name,
        from_column: from_column,
        to_schema: 'stress',
        to_table: toTable.name,
        to_column,
        type,
        name: '',
        note: '',
      })
    }
  }

  return { tables, relations, declaredFks }
}

/** Attach stress data to window for console-driven testing. */
export function mountStress(): void {
  const result = generateStressData(30, 50, 50)
  const target = window as unknown as { __erStress: StressData }
  target.__erStress = result
  const columnCount = result.tables.reduce(
    (sum: number, t: { columns: unknown[] }) => sum + t.columns.length,
    0,
  )
  console.log(
    `[stress] ${result.tables.length} tables, ${columnCount} columns, ${result.relations.length} manual + ${Object.values(result.declaredFks).flat().length} FK relations`,
  )
}
