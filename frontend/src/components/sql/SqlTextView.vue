<script setup lang="ts">
/**
 * Read-only CodeMirror view over SQL text (the DDL panel): MySQL
 * highlighting on the shared palette, no gutters or editing toolkit.
 * No lineWrapping extension — lines stay on one row and the scroller
 * scrolls horizontally. The parent owns the text.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MySQL, sql } from '@codemirror/lang-sql'
import { syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { drawSelection, EditorView } from '@codemirror/view'
import { sqlChromeTheme, sqlSyntaxPalette } from '@/components/sql/sqlTheme'

const props = withDefaults(defineProps<{ text: string; sizeClass?: string }>(), {
  sizeClass: 'text-data',
})

const host = ref<HTMLElement | null>(null)
let view: EditorView | undefined

onMounted(() => {
  view = new EditorView({
    state: EditorState.create({
      doc: props.text,
      extensions: [
        sql({ dialect: MySQL, upperCaseKeywords: true }),
        syntaxHighlighting(sqlSyntaxPalette),
        sqlChromeTheme,
        // CodeMirror owns mouse selection itself and renders it through
        // drawSelection — without it a drag selects in state only, and
        // nothing visible or copyable comes out. readOnly alone (not
        // editable:false) keeps the native clipboard path alive.
        drawSelection(),
        EditorState.readOnly.of(true),
      ],
    }),
    parent: host.value ?? undefined,
  })
})

onBeforeUnmount(() => view?.destroy())

// Text swaps (a new table's DDL) replace the whole document.
watch(
  () => props.text,
  (text) => {
    if (view && text !== view.state.doc.toString()) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
    }
  },
)
</script>

<template>
  <div ref="host" class="min-h-0 flex-1 font-mono select-text" :class="sizeClass" />
</template>
