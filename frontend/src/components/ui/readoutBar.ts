/**
 * Entry model of UiReadoutBar: the bar shows the first entry whose
 * text is non-empty, one line at a time — priority is entry order.
 */
export interface ReadoutEntry {
  text: string
  /** error renders in the semantic error tone; the default is muted. */
  tone?: 'error'
  /** Hover tooltip; defaults to the text. */
  title?: string
}
