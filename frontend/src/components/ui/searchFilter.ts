/**
 * The search panel's filter: one pass builds the matches and their
 * quality tier, then rank order feeds the render cap. The query reads
 * through the shared segmented reader (lib/searchCore) over the title
 * plus the optional keywords — segments may span both fields — and the
 * first segment's match position sets the tier: a title prefix
 * outranks a title infix, which outranks a keyword-only hit. Ties keep
 * corpus order, so an empty query (no pattern) reads the corpus as-is.
 */
import { highlightRegExp } from '@/lib/searchCore'

export interface FilterResult<T> {
  list: T[]
  /** Entries past the cap, in rank order — the panel's "more" line. */
  omitted: number
}

export function filterEntries<T extends { title: string; keywords?: string }>(
  entries: readonly T[],
  query: string,
  cap: number,
): FilterResult<T> {
  const pattern = highlightRegExp(query)
  if (!pattern) {
    return {
      list: entries.slice(0, cap),
      omitted: Math.max(0, entries.length - cap),
    }
  }
  // Tier 0 is the title-prefix hit, 1 a title infix, 2 a keyword-only
  // hit (the first group's start sits at or past the title's end).
  const ranked: { entry: T; tier: number; order: number }[] = []
  for (let order = 0; order < entries.length; order++) {
    const entry = entries[order]
    const text = entry.keywords ? `${entry.title} ${entry.keywords}` : entry.title
    const start = pattern.exec(text)?.indices?.[1]?.[0]
    if (start === undefined) continue
    const tier = start >= entry.title.length ? 2 : start === 0 ? 0 : 1
    ranked.push({ entry, tier, order })
  }
  ranked.sort((a, b) => a.tier - b.tier || a.order - b.order)
  return {
    list: ranked.slice(0, cap).map((ranked) => ranked.entry),
    omitted: Math.max(0, ranked.length - cap),
  }
}
