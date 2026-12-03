/**
 * Shared CodeMirror chrome for SQL surfaces: the syntax palette over
 * --syntax-* tokens plus the base chrome every SQL view wants. The
 * editor layers its own overlays (gutters, tooltips, panels) on top;
 * read-only viewers take just these.
 */
import { HighlightStyle } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags as highlightTags } from '@lezer/highlight'

// Theme-anchored syntax palette: variables resolve per light/dark, so
// no editor color is hardcoded against a single background.
export const sqlSyntaxPalette = HighlightStyle.define([
  { tag: [highlightTags.keyword, highlightTags.null, highlightTags.bool], color: 'var(--syntax-keyword)' },
  { tag: highlightTags.string, color: 'var(--syntax-string)' },
  { tag: [highlightTags.number, highlightTags.integer], color: 'var(--syntax-number)' },
  { tag: highlightTags.comment, color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [highlightTags.variableName, highlightTags.className], color: 'var(--syntax-name)' },
  { tag: highlightTags.operator, color: 'var(--syntax-operator)' },
])

export const sqlChromeTheme = EditorView.theme({
  // Font size comes from the host element's class, not here — every
  // consumer sizes itself (editor 12px, dense panels 11px).
  '&': { backgroundColor: 'transparent', height: '100%' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)' },
  // The viewer is not contenteditable (no caret), so the app's global
  // user-select:none would stick — theme styles are unlayered and win.
  // The content fills the panel's height: a click on the empty space
  // below the text still counts as inside it, so a selection can start
  // anywhere in the panel — the editor's own mental model.
  '.cm-content': { padding: '8px 0', userSelect: 'text', minHeight: '100%' },
  '.cm-focused': { outline: 'none' },
  // The selection layer carries the tint as a solid color at element
  // opacity — color-mix values render unreliably in the ::selection
  // pseudo-element, and the native selection stays transparent
  // (CodeMirror default) so it cannot cover the layer.
  '.cm-selectionBackground': {
    backgroundColor: 'var(--primary)',
    opacity: '0.25',
  },
})
