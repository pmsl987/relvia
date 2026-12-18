/** The maps every structure grid derives from its column spec:
 *  field -> slot for the changed-cell marks, header -> field for the
 *  text verbs (fill, paste — toggle columns carry no text verb), and
 *  header -> the Delete verb's staged value. The toggle rule lives
 *  here once.
 */

export interface GridColumnSpecBase {
  name: string
  field: string
  /** The Delete verb's staged value; undefined = the column has no
   *  empty edit state. */
  clear?: string
  /** A checkbox column (no text verb). */
  toggle?: boolean
}

export function gridColumnMaps<S extends GridColumnSpecBase>(spec: readonly S[]): {
  fieldColumns: Record<string, number>
  textColumns: Partial<Record<string, string>>
  clearText: Partial<Record<string, string>>
} {
  return {
    fieldColumns: Object.fromEntries(spec.map((column, index) => [column.field, index])),
    textColumns: Object.fromEntries(
      spec.filter((column) => !column.toggle).map(({ name, field }) => [name, field]),
    ),
    clearText: Object.fromEntries(
      spec
        .filter((column) => column.clear !== undefined)
        .map(({ name, clear }) => [name, clear as string]),
    ),
  }
}
