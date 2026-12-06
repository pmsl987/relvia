<script setup lang="ts">
/**
 * The index key-parts popover's reference page: the real component
 * with a demo word list. The cell text is the one source — every
 * popover edit recomposes it immediately, the way the plan follows the draft
 * in the structure tab.
 */
import { computed, ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import IndexPartsOverlay from '@/features/workspace/IndexPartsOverlay.vue'

/** The demo table's columns (a long text column demonstrates prefixes). */
const COLUMN_WORDS = ['id', 'name', 'category', 'created_at', 'payload', 'meta_json']

const open = ref(false)
const text = ref('category, name(10) DESC')
const anchor = ref({ left: 0, top: 0, right: 0, bottom: 0 })
const anchorEl = ref<HTMLElement | null>(null)

const simulatedSql = computed(() =>
  text.value.trim() !== ''
    ? `ALTER TABLE \`db\`.\`demo\`\n  ADD INDEX \`k_demo\` (${text.value});`
    : '—',
)

function onAnchorClick(): void {
  const rect = (anchorEl.value as HTMLElement).getBoundingClientRect()
  anchor.value = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
  open.value = !open.value
}
</script>

<template>
  <DocShell
    name="Index parts editor"
    purpose="Structured key-parts view over the free-text cell. Every edit recomposes the text immediately — no confirm step."
  >
    <DocSection title="Live demo">
      <div class="flex max-w-xl flex-col gap-2">
        <button
          ref="anchorEl"
          class="flex cursor-pointer items-center justify-between gap-2 rounded border border-border bg-card px-2 py-1.5 text-left font-mono text-2xs text-foreground hover:bg-accent"
          @click="onAnchorClick"
        >
          <span class="truncate">{{ text || '(empty)' }}</span>
          <span class="text-muted-foreground">⋯</span>
        </button>
        <div class="rounded border border-border bg-muted/40 px-2 py-1.5">
          <p class="text-3xs text-muted-foreground">the cell keeps the free text (the one source)</p>
          <p class="font-mono text-2xs text-foreground select-text">{{ text || '—' }}</p>
          <p class="mt-1.5 text-3xs text-muted-foreground">the plan follows at once (simulated)</p>
          <pre class="font-mono text-2xs text-foreground select-text">{{ simulatedSql }}</pre>
        </div>
      </div>
      <template #notes>
        In the real grid a right-click on the parts cell opens this
        popover anchored under the cell. Drag the handle to reorder (the
        key order is the leftmost-prefix semantics), pick a column from
        the word list, type a prefix length, toggle DESC. A functional
        part shows as a read-only expression row. Escape closes the
        word list first, the popover second; an outside press closes it.
      </template>
    </DocSection>

    <IndexPartsOverlay
      v-if="open"
      :text="text"
      :columns="COLUMN_WORDS"
      :anchor="anchor"
      @compose="text = $event"
      @close="open = false"
    />
  </DocShell>
</template>
