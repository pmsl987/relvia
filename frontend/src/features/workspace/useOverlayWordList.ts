/**
 * The parts overlays' word-list session: the locate-not-filter picker
 * over a per-field word list (the list stays full; the typed text
 * locates the first prefix match). One instance per overlay; the ids
 * are the row ids (the reference popover's table entry uses a fixed
 * id). The shell consumes the last two members: the inside-press
 * containment and the retirement (the Escape's first level).
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

export interface OverlayWordList<Id extends number | string = number | string> {
  /** The id whose word list is open; null keeps none. */
  open: Ref<Id | null>
  /** The typed location text (never filters — it locates). */
  query: Ref<string>
  /** The first prefix match in the open field's word list. */
  locatedIndex: ComputedRef<number>
  /** The open word list's field wrapper (the input and the list
   *  itself): the only inside-press surface that keeps it open. */
  setWrapEl: (id: Id, el: unknown) => void
  /** Focus opens the list at the field's current text. */
  focus: (id: Id, text: string) => void
  /** A second mousedown on the focused field retires the list. */
  toggle: (id: Id, event: MouseEvent) => void
  /** A pick writes through the overlay's own apply and retires. */
  pick: (id: Id, word: string) => void
  /** Enter commits the located word. */
  onInputKeydown: (event: KeyboardEvent, id: Id) => void
  /** Whether a press target sits inside the open list's wrapper. */
  holdsPress: (target: Node) => boolean
  /** Retire the open list (the Escape's first level). */
  retire: () => void
}

export function useOverlayWordList<Id extends number | string = number | string>(io: {
  /** The word list of the field with the given id. */
  words: (id: Id) => readonly string[]
  /** A picked word is written to the overlay's own state. */
  apply: (id: Id, word: string) => void
}): OverlayWordList<Id> {
  const open = ref(null) as Ref<Id | null>
  const query = ref('')

  const wrapEls = new Map<Id, HTMLElement>()

  function setWrapEl(id: Id, el: unknown): void {
    if (el === null) wrapEls.delete(id)
    else wrapEls.set(id, el as HTMLElement)
  }

  /** The first word in the list that the typed text prefixes. */
  const locatedIndex = computed(() => {
    const id = open.value
    if (id === null) return -1
    const lowered = query.value.toLowerCase()
    return io.words(id).findIndex((word) => word.toLowerCase().startsWith(lowered))
  })

  function focus(id: Id, text: string): void {
    open.value = id
    query.value = text
  }

  function toggle(id: Id, event: MouseEvent): void {
    if (open.value !== id) return // closed: the focus that follows opens it
    if (document.activeElement !== event.target) return // refocusing: let focus re-open
    event.preventDefault()
    open.value = null
  }

  function pick(id: Id, word: string): void {
    io.apply(id, word)
    query.value = word
    open.value = null
  }

  function onInputKeydown(event: KeyboardEvent, id: Id): void {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const word = io.words(id)[locatedIndex.value]
    if (word !== undefined) pick(id, word)
  }

  function holdsPress(target: Node): boolean {
    const id = open.value
    if (id === null) return false
    return wrapEls.get(id)?.contains(target) ?? false
  }

  function retire(): void {
    open.value = null
  }

  return {
    open,
    query,
    locatedIndex,
    setWrapEl,
    focus,
    toggle,
    pick,
    onInputKeydown,
    holdsPress,
    retire,
  }
}
