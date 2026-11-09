<script setup lang="ts">
/**
 * Value view of the bottom dock: mirrors the focused cell's full
 * content — long TEXT/JSON values that truncate in the grid stay
 * readable here. The dock owns height, dismissal, and persistence;
 * this is pure content. A shell for future bottom-dock tabs (DDL /
 * row detail) grows from the header pill pattern in App.vue.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  /** The focused cell's projection, or null when nothing is focused. */
  cell: { column: string; type: string; value: unknown } | null
}>()

const { t } = useI18n()

const isNull = computed(
  () =>
    props.cell !== null &&
    (props.cell.value === null || props.cell.value === undefined),
)

function display(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2) ?? String(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div v-if="cell" class="flex h-6 shrink-0 items-center gap-2 border-b border-border/60 px-2">
      <span class="font-mono text-2xs font-semibold text-foreground">{{ cell.column }}</span>
      <span class="font-mono text-3xs text-muted-foreground">{{ cell.type }}</span>
    </div>
    <div class="flex min-h-0 flex-1 flex-col">
      <textarea
        v-if="cell"
        readonly
        class="min-h-0 flex-1 resize-none bg-transparent px-2 py-1 font-mono text-2xs leading-5 text-foreground outline-none"
        :class="isNull ? 'text-muted-foreground/60 italic' : ''"
        :value="display(cell.value)"
        spellcheck="false"
      />
      <p v-else class="p-3 text-2xs text-muted-foreground">{{ t('workspace.previewHint') }}</p>
    </div>
  </div>
</template>
