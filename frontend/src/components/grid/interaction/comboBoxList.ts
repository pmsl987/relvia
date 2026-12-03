/**
 * The combobox cell editor's pure list math: where the highlight sits
 * for a draft, and where it moves. DOM-free — the grid binds these to
 * its teleported list.
 */

/** The option a draft points at. The list is never filtered — the draft
 *  only locates: the first entry it prefixes, case-insensitively (a
 *  complete value matches its own entry); nothing (-1) when it prefixes
 *  none, so the free text stands and Enter commits it as typed. */
export function locateComboOption(options: readonly string[], draft: string): number {
  const prefix = draft.trim().toLowerCase()
  if (prefix === '') return -1
  return options.findIndex((option) => option.toLowerCase().startsWith(prefix))
}

/** The highlight's next index, wrapping at both ends; -1 (nothing
 *  highlighted) steps to the head/tail. An empty list stays -1. */
export function moveComboHighlight(
  itemCount: number,
  current: number,
  stride: 1 | -1,
): number {
  if (itemCount === 0) return -1
  if (current === -1) return stride === 1 ? 0 : itemCount - 1
  return (current + stride + itemCount) % itemCount
}
