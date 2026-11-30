/** The draft mechanism's shared addressing and change shapes. Row
 *  identity is a union: structure drafts own stable row ids; the data
 *  grid owns page coordinates — an index plus the page epoch it was
 *  valid under (paginated server rows have no id). */

export interface IdentityRowRef<T = number | string> {
  kind: 'identity'
  rowId: T
}

export interface CoordinateRowRef {
  kind: 'coordinate'
  index: number
  pageEpoch: number
}

export type RowRef = IdentityRowRef | CoordinateRowRef

export interface CellChange<R extends RowRef = RowRef> {
  row: R
  field: string
  after: unknown
}

/** The identity hosts' row lookup: the draft row at the index, its id
 *  as the ref. */
export function identityRowAt<T>(
  rows: readonly { id: T }[] | undefined,
  index: number,
): IdentityRowRef<T> | null {
  const row = rows?.[index]
  return row ? { kind: 'identity', rowId: row.id } : null
}
