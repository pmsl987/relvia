<script setup lang="ts">
/**
 * Tab reference: two levels of tab grammar. The primary strip navigates
 * workspace objects — cards fused with the content card below (the
 * droplet feet bridge strip and card). Inline selectors switch
 * snapshots inside a panel — flat pills that stay visibly lighter.
 * Sub-grammar shared by both: mono labels, hover foreground/5, close
 * reveals in place (opacity, never reflow).
 */
import { ref } from 'vue'
import { Network, SquareCode, X } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'

const activePrimary = ref('users')
const primary = [
  { id: 'users', kind: 'table', label: 'shop.users', dirty: false, busy: false },
  { id: 'q1', kind: 'query', label: 'Query 1', dirty: true, busy: false },
  { id: 'er', kind: 'canvas', label: 'Relations', dirty: false, busy: true },
] as const

const activeInline = ref('r2')
const runs = [
  { id: 'r1', sequence: 1, meta: '1240 rows · 82ms' },
  { id: 'r2', sequence: 2, meta: '3 rows · 12ms' },
  { id: 'r3', sequence: 3, meta: 'failed' },
] as const
</script>

<template>
  <DocShell name="Tab" purpose="Two levels of tab grammar: object navigation (fused card tabs) vs panel-internal switching (flat pills).">
    <DocSection title="Primary strip (object tabs)">
      <div class="max-w-2xl overflow-hidden rounded border border-border">
        <div class="scrollbar-none relative flex h-7 items-center gap-0.5 border-b border-border bg-muted/40 px-1">
          <button
            v-for="tab in primary"
            :key="tab.id"
            class="group relative flex shrink-0 cursor-pointer items-center gap-1 rounded-t px-2 py-1 font-mono text-2xs"
            :class="[
              tab.id === activePrimary
                ? 'z-10 bg-card text-foreground shadow-1 tab-feet'
                : 'text-muted-foreground hover:bg-foreground/5',
              tab.busy ? 'tab-busy' : '',
            ]"
            @click="activePrimary = tab.id"
          >
            <SquareCode v-if="tab.kind === 'query'" class="size-2.5 shrink-0 text-primary" />
            <Network v-else-if="tab.kind === 'canvas'" class="size-2.5 shrink-0 text-primary" />
            {{ tab.label }}
            <!-- dirty dot: staged edits live in this tab's buffer -->
            <span v-if="tab.dirty" class="size-1 shrink-0 rounded-full bg-primary" />
            <span class="rounded p-0.5 opacity-0 hover:bg-foreground/5 group-hover:opacity-100">
              <X class="size-2.5" />
            </span>
          </button>
        </div>
        <div class="h-20 bg-card/50" />
      </div>
      <template #notes>
        The active tab fuses with the content card: bg-card + shadow-1,
        no border, no indicator line — the 4px concave droplet feet
        (tab-feet) bridge strip and card. Inactive tabs are transparent
        text. Strip: h-7 on bg-muted/40, wheel scrolls, drag reorders
        (the workspace wires those). The dirty dot marks staged edits;
        a running tab takes tab-busy. Mirrors WorkspaceMain's strip —
        keep the two in step when the grammar changes.
      </template>
    </DocSection>

    <DocSection title="Inline selector (panel tabs)">
      <div class="max-w-2xl rounded border border-border bg-card p-2">
        <div class="flex items-center gap-1">
          <button
            v-for="run in runs"
            :key="run.id"
            class="group flex max-w-64 shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-2xs"
            :class="
              run.id === activeInline
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:bg-foreground/5'
            "
            @click="activeInline = run.id"
          >
            <span class="shrink-0 font-medium">#{{ run.sequence }}</span>
            <span class="shrink-0" :class="run.meta === 'failed' ? 'text-error-text' : 'text-muted-foreground'">
              {{ run.meta }}
            </span>
            <span class="shrink-0 rounded p-0.5 opacity-0 hover:bg-foreground/5 group-hover:opacity-100">
              <X class="size-2.5" />
            </span>
          </button>
        </div>
      </div>
      <template #notes>
        Panel-level switching stays visibly lighter than object
        navigation: flat pills, bg-accent when active, no border, no
        indicator. Rows may carry run state (error tone, counts). Used by
        the query result history.
      </template>
    </DocSection>
  </DocShell>
</template>
