/** The segmented wildcard reader shared by the schema tree's search and
 *  the command palette's filter — one syntax, both surfaces. A space,
 *  '%' or '*' separates segments that must appear in order, and both
 *  ends are implicitly wildcarded, so plain text behaves as a substring
 *  search. SQL's '_' is deliberately not a separator — snake_case names
 *  must stay searchable literally. A literal separator character inside
 *  a name is indistinguishable from the pattern reading, which wins. */

export function escapePatternText(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

/** The whole-query matcher; null when the query is empty (no filter). */
export function patternRegExp(text: string): RegExp | null {
  const query = text.trim()
  if (!query) return null
  return new RegExp(query.split(/[\s%*]+/).map(escapePatternText).join('.*'), 'i')
}

/** The same segments compiled with capture groups and the indices flag,
 *  so nameParts can locate each segment's match. */
export function highlightRegExp(text: string): RegExp | null {
  const segments = text
    .trim()
    .split(/[\s%*]+/)
    .filter((segment) => segment !== '')
  if (segments.length === 0) return null
  return new RegExp(segments.map((segment) => `(${escapePatternText(segment)})`).join('.*'), 'id')
}

export interface NamePart {
  text: string
  hit: boolean
}

/** Split a name around the query's segment matches: matched stretches
 *  come back flagged, in order, with the between-text kept. Without a
 *  pattern (or no match on this name) the name comes back whole. */
export function nameParts(name: string, pattern: RegExp | null): NamePart[] {
  const match = pattern?.exec(name)
  const indices = match?.indices
  if (!indices) return [{ text: name, hit: false }]
  const parts: NamePart[] = []
  let cursor = 0
  for (let group = 1; group < indices.length; group++) {
    const range = indices[group]
    if (!range) continue
    const [start, end] = range
    if (start > cursor) parts.push({ text: name.slice(cursor, start), hit: false })
    parts.push({ text: name.slice(start, end), hit: true })
    cursor = end
  }
  if (cursor < name.length) parts.push({ text: name.slice(cursor), hit: false })
  return parts
}
