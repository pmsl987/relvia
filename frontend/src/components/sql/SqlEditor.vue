<script setup lang="ts">
/**
 * CodeMirror wrapper for the SQL editor: MySQL syntax, keyword and
 * table-name completion, and the standard editing toolkit (line
 * numbers, find/replace, line comment, indent, selection-match
 * highlighting). The run keybinding: Mod-Enter runs the statement at
 * the cursor — or the selection when one exists. Syntax and overlay
 * colors bind to CSS variables so light/dark themes both read. The
 * parent owns the text; this component never mutates it on its own.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { autocompletion, closeBrackets } from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  selectAll,
  toggleComment,
} from '@codemirror/commands'
import { MySQL, sql } from '@codemirror/lang-sql'
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import { openSearchPanel, search, searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { EditorState, Compartment } from '@codemirror/state'
import {
  drawSelection,
  type Command,
  EditorView,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { statementAt } from '@/components/sql/statementSplitter'
import { copyText } from '@/lib/clipboard'
import { sqlChromeTheme, sqlSyntaxPalette } from '@/components/sql/sqlTheme'

const props = defineProps<{
  modelValue: string
  /** Table → columns supply for schema-aware completion. */
  schemaSupply?: Record<string, string[]>
}>()

const emit = defineEmits<{
  'update:modelValue': [text: string]
  run: [statement: string]
  runAll: []
  /** Right-click on the editor: the host renders the context menu. */
  contextMenu: [payload: { x: number; y: number; selectedText: string }]
}>()

const host = ref<HTMLElement | null>(null)
let view: EditorView | undefined

// Reconfigured when the schema supply changes (connection/schema
// switch) without rebuilding the editor.
const languageCompartment = new Compartment()

const languageExtension = computed(() =>
  sql({ dialect: MySQL, schema: props.schemaSupply ?? {}, upperCaseKeywords: true }),
)

function statementToRun(): string | null {
  if (!view) return null
  const selection = view.state.selection.main
  if (!selection.empty) {
    const text = view.state.sliceDoc(selection.from, selection.to).trim()
    if (text) return text
  }
  return statementAt(view.state.doc.toString(), selection.head)
}

function runAtCursor(): boolean {
  const statement = statementToRun()
  if (!statement) return true // consume the key either way
  emit('run', statement)
  return true
}

/** The statement a toolbar Run would target (selection or cursor). */
function currentStatement(): string | null {
  return statementToRun()
}

/** Named editor commands for the context menu. CodeMirror ships no
 *  clipboard commands, so cut/copy/paste go through the async
 *  clipboard API against the current selection. */
const namedCommands: Record<string, Command> = {
  selectAll,
  find: openSearchPanel,
  copy: (target) => {
    const range = target.state.selection.main
    if (range.empty) return false
    copyText(target.state.sliceDoc(range.from, range.to))
    return true
  },
  cut: (target) => {
    const range = target.state.selection.main
    if (range.empty) return false
    copyText(target.state.sliceDoc(range.from, range.to))
    target.dispatch({ changes: { from: range.from, to: range.to } })
    return true
  },
  paste: (target) => {
    void navigator.clipboard.readText().then((text) => {
      if (!text) return
      target.dispatch({ changes: { ...target.state.selection.main, insert: text } })
    })
    return true
  },
}

function executeCommand(name: string): void {
  if (!view) return
  view.focus()
  namedCommands[name]?.(view)
}

defineExpose({ currentStatement, executeCommand })

onMounted(() => {
  view = new EditorView({
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        history(),
        keymap.of([
          { key: 'Mod-Enter', run: runAtCursor },
          { key: 'Mod-Shift-Enter', run: () => (emit('runAll'), true) },
          { key: 'Mod-/', run: toggleComment },
          indentWithTab,
          ...searchKeymap,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        lineNumbers(),
        drawSelection(),
        closeBrackets(),
        bracketMatching(),
        indentOnInput(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        search({ top: true }),
        languageCompartment.of(languageExtension.value),
        syntaxHighlighting(sqlSyntaxPalette),
        autocompletion({ icons: false }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString())
        }),
        // The app shell suppresses native context menus; the editor
        // raises its own payload for the host's menu instead.
        EditorView.domEventHandlers({
          contextmenu(event: MouseEvent) {
            event.preventDefault()
            const selection = view?.state.selection.main
            const selectedText =
              selection && !selection.empty ? view!.state.sliceDoc(selection.from, selection.to) : ''
            emit('contextMenu', { x: event.clientX, y: event.clientY, selectedText })
            return true
          },
        }),
        sqlChromeTheme,
        // Editor-only overlays; the shared chrome lives in sqlTheme.ts.
        EditorView.theme({
          '.cm-gutters': {
            backgroundColor: 'transparent',
            borderColor: 'var(--border)',
            color: 'var(--muted-foreground)',
          },
          // Overlays (completion tooltip, search panel, selection
          // matches) inherit the token palette — their defaults are
          // light-only and would glare in dark mode. The completion
          // list mirrors the FilterBar suggestion popover: rounded,
          // inset items, accent selection.
          '.cm-tooltip': {
            backgroundColor: 'var(--popover)',
            color: 'var(--popover-foreground)',
            border: '1px solid var(--border)',
            borderRadius: '8px',
            boxShadow: 'var(--shadow-2)',
          },
          '.cm-tooltip.cm-tooltip-autocomplete': { padding: '4px 0', fontSize: '0.75rem' },
          '.cm-tooltip.cm-tooltip-autocomplete > ul': {
            // mono: completion candidates are identifiers, they follow
            // the editor's own script (the base theme's monospace
            // stays); descriptive text inside items is sans
            fontFamily: 'var(--font-mono)',
            maxHeight: '14rem',
          },
          '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
            borderRadius: '6px',
            margin: '0 4px',
            padding: '4px 8px',
          },
          '.cm-tooltip.cm-tooltip-autocomplete ul li[aria-selected]': {
            backgroundColor: 'var(--accent)',
            color: 'var(--accent-foreground)',
          },
          '.cm-panels': {
            backgroundColor: 'var(--card)',
            color: 'var(--card-foreground)',
          },
          '.cm-searchMatch': {
            backgroundColor: 'color-mix(in srgb, var(--warning) 40%, transparent)',
          },
          '.cm-searchMatch-selected': {
            backgroundColor: 'color-mix(in srgb, var(--warning) 70%, transparent)',
          },
        }),
      ],
    }),
    parent: host.value ?? undefined,
  })
})

onBeforeUnmount(() => view?.destroy())

// External text changes flow in; the update listener's own emit would
// bounce straight back, so guard on inequality.
watch(
  () => props.modelValue,
  (text) => {
    if (view && text !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    }
  },
)

watch(languageExtension, (extension) => {
  view?.dispatch({ effects: languageCompartment.reconfigure(extension) })
})
</script>

<template>
  <div ref="host" class="min-h-0 flex-1 overflow-auto font-mono text-xs" />
</template>
