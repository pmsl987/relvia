/** The foreign-key action words' single source: the DDL spellings
 *  (the combobox's option list and the grids' display words), the
 *  staged words the wire accepts (lowercased on stage), and the
 *  synonym rule the comparisons share. The synonym rule is
 *  comparison-only — the display keeps each side's own word. */

/** The action words in their DDL spellings. */
export const FK_ACTION_DDL_WORDS: readonly string[] = [
  'RESTRICT',
  'CASCADE',
  'SET NULL',
  'NO ACTION',
]

/** The staged action words the wire accepts. */
export const FK_ACTION_STAGED_WORDS: ReadonlySet<string> = new Set(
  FK_ACTION_DDL_WORDS.map((word) => word.toLowerCase()),
)

const STAGED_TO_DDL: Record<string, string> = Object.fromEntries(
  FK_ACTION_DDL_WORDS.map((word) => [word.toLowerCase(), word]),
)

/** The staged word's DDL spelling; an unknown word renders as-is. */
export function ddlActionWord(staged: string): string {
  return STAGED_TO_DDL[staged] ?? staged
}

/** Case-insensitive equality, with the NO ACTION / RESTRICT synonym
 *  pair treated as one behavior. */
export function sameActionWords(a: string, b: string): boolean {
  const left = a.trim().toLowerCase()
  const right = b.trim().toLowerCase()
  if (left === right) return true
  return (
    (left === 'no action' && right === 'restrict') ||
    (left === 'restrict' && right === 'no action')
  )
}
