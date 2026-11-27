/** The draft ledger: every staging verb's outcome lands here as one
 *  record. Consumers (dirty marks, strip verbs, a future undo) derive
 *  from records, never from verb-internal state.
 *
 *  Row identity is a union: structure drafts own stable row ids; the
 *  data plane owns page coordinates — an index plus the page epoch it
 *  was valid under (paginated server rows have no id). */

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

export interface DraftRecord {
  source: string
  changes: CellChange[]
}

export interface DraftChannel {
  records: DraftRecord[]
  record(changes: CellChange[], source: string): void
}

export function createDraftChannel(): DraftChannel {
  const records: DraftRecord[] = []
  return {
    records,
    record(changes, source) {
      if (changes.length === 0) return
      records.push({ source, changes })
    },
  }
}
