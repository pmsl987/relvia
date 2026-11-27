/** The selection's cell identity: rows mapped to the data-column
 *  indexes picked within them. Column members are data indexes —
 *  pins, hiding and reordering reposition columns without
 *  reinterpreting the set. Ref updates stay wholesale: callers clone
 *  a set, work on the clone with the helpers below, then assign it. */

export type CellSet = Map<number, Set<number>>

/** A fresh empty set. */
export function cellSet(): CellSet {
  return new Map()
}

/** An independent copy — row buckets are copied too. */
export function cellSetClone(set: CellSet): CellSet {
  const copy: CellSet = new Map()
  for (const [row, columns] of set) copy.set(row, new Set(columns))
  return copy
}

export function cellSetHas(set: CellSet | undefined, row: number, column: number): boolean {
  return set?.get(row)?.has(column) ?? false
}

export function cellSetAdd(set: CellSet, row: number, column: number): CellSet {
  const columns = set.get(row)
  if (columns) columns.add(column)
  else set.set(row, new Set([column]))
  return set
}

export function cellSetDelete(set: CellSet, row: number, column: number): CellSet {
  const columns = set.get(row)
  if (!columns) return set
  columns.delete(column)
  if (columns.size === 0) set.delete(row)
  return set
}

export function cellSetToggle(set: CellSet, row: number, column: number): CellSet {
  return cellSetHas(set, row, column)
    ? cellSetDelete(set, row, column)
    : cellSetAdd(set, row, column)
}

/** The picked rows, ascending. */
export function cellSetRows(set: CellSet): number[] {
  return [...set.keys()].sort((a, b) => a - b)
}

/** The picked cell count across all rows. */
export function cellSetSize(set: CellSet): number {
  let size = 0
  for (const columns of set.values()) size += columns.size
  return size
}

/** "row,column" pairs, rows then columns ascending — the assertion
 *  and debug projection. */
export function cellSetKeyList(set: CellSet): string[] {
  const keys: string[] = []
  for (const row of cellSetRows(set)) {
    for (const column of [...(set.get(row) ?? [])].sort((a, b) => a - b)) {
      keys.push(`${row},${column}`)
    }
  }
  return keys
}
