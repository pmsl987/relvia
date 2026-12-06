/**
 * The table-options form's charset pair rule and collation vocabulary,
 * pure so both earn a spec of their own. The words are SQL proper
 * nouns and stay untranslated.
 */

/** The default collation of each charset the form offers — a charset
 *  switch stages this pair so the form's two rows tell one story (the
 *  state the server lands on when the collation rides along
 *  explicitly). utf8mb4's is the 8.0 collation; the app's server
 *  judgment is pinned to 8.x. */
const DEFAULT_COLLATIONS: Record<string, string> = {
  utf8mb4: 'utf8mb4_0900_ai_ci',
  utf8mb3: 'utf8mb3_general_ci',
  latin1: 'latin1_swedish_ci',
  ascii: 'ascii_general_ci',
  binary: 'binary',
}

/** The stage value for one charset pick: a collation the new charset
 *  can carry rides the same gesture, otherwise the charset's own
 *  default collation does — either way the pair form
 *  "charset:collation" lands as one undo step. */
export function charsetStageValue(nextCharset: string, currentCollation: string): string {
  const carried =
    currentCollation.startsWith(nextCharset + '_') || currentCollation === nextCharset
  const collation = carried
    ? currentCollation
    : (DEFAULT_COLLATIONS[nextCharset] ?? `${nextCharset}_general_ci`)
  return `${nextCharset}:${collation}`
}

/** The collation candidates under one charset: the carried values
 *  first, then the charset's common collations — binary has exactly
 *  one collation, itself, so the synthesized family names stop. */
export function collationCandidates(charset: string, carried: string[]): string[] {
  const common =
    charset === 'binary'
      ? ['binary']
      : [
          ...(charset === 'utf8mb4' ? ['utf8mb4_0900_ai_ci'] : []),
          `${charset}_general_ci`,
          `${charset}_bin`,
        ]
  return [...new Set([...carried, ...common])].filter(Boolean)
}
