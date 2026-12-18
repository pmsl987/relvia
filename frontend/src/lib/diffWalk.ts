/** The add/drop/claim walker the structure diffs share: every draft
 *  row either adds (no origin), claims its current original by name
 *  and hands the pair to the caller's field comparison, or — for
 *  originals no row claims — the original drops. The per-diff code is
 *  the field comparison and the claimed row's own classification (the
 *  index's name-only rename, the column draft's moves); the shared
 *  walk lives here once.
 */

interface NameKeyedDiffIO<
  Change,
  Current extends { name: string },
  Row extends { origin: string | null },
  Field extends string,
> {
  original: readonly Current[]
  draft: readonly Row[]
  /** A brand-new row's change (nothing of it is on the server yet). */
  addOf: (row: Row) => Change
  /** One claimed row's field comparison against its current original. */
  fieldsOf: (current: Current, row: Row) => Field[]
  /** The claimed row's change from its fields; null stages nothing
   *  (every field equal, or the row classifies otherwise — the index's
   *  name-only rename returns its own change here). */
  changeOf: (origin: string, row: Row, current: Current, fields: Field[]) => Change | null
  /** The drop change for an unclaimed original. */
  dropOf: (origin: string) => Change
  /** Unclaimed originals the drop walk skips (PRIMARY never appears
   *  in the index draft). */
  skipDrop?: (current: Current) => boolean
}

export function nameKeyedDiff<
  Change,
  Current extends { name: string },
  Row extends { origin: string | null },
  Field extends string,
>(io: NameKeyedDiffIO<Change, Current, Row, Field>): Change[] {
  const currentByName = new Map(io.original.map((current) => [current.name, current]))
  const changes: Change[] = []
  const claimed = new Set<string>()

  for (const row of io.draft) {
    if (row.origin === null) {
      changes.push(io.addOf(row))
      continue
    }
    const current = currentByName.get(row.origin)
    if (!current) continue // a vanished origin is the plan channel's error to raise
    claimed.add(row.origin)
    const change = io.changeOf(row.origin, row, current, io.fieldsOf(current, row))
    if (change !== null) changes.push(change)
  }
  for (const current of io.original) {
    if (!(io.skipDrop?.(current) ?? false) && !claimed.has(current.name)) {
      changes.push(io.dropOf(current.name))
    }
  }
  return changes
}
