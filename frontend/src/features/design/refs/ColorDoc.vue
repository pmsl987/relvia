<script setup lang="ts">
/**
 * Color reference (#/dev/design → Foundations → Color): the
 * status-color rule system as live tokens — one hand-picked base per
 * meaning, wash and ink derived in CSS, both themes side by side. A
 * display page — it edits and persists nothing.
 */
import { ChevronRight } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'

interface Family {
  fill: string
  text?: string
  glyph?: boolean
  sample: string
}

// Token names, not hex values: the samples read the live variables, so
// stylesheet retunes keep flowing through without stale labels.
const families: Family[] = [
  { fill: 'success', text: 'success-text', glyph: true, sample: 'Synced' },
  { fill: 'warning', text: 'warning-text', glyph: true, sample: 'Slow link' },
  { fill: 'error', text: 'error-text', glyph: true, sample: 'Failed' },
  { fill: 'info', text: 'info-text', glyph: true, sample: 'Read only' },
  { fill: 'primary', sample: 'Action' },
]

// The scoped .dark wrapper is the whole dual-theme trick: the class
// re-resolves the tokens for its subtree, so the Dark column shows the
// real dark values next to the real light ones without touching the
// app's own theme pick.
const themeColumns = [
  { key: 'light', label: 'Light', wrap: '' },
  { key: 'dark', label: 'Dark', wrap: 'dark' },
]
</script>

<template>
  <DocShell
    name="Color"
    purpose="The status-color rule system as live tokens — one hand-picked base per meaning, wash and ink derived in CSS, both themes side by side."
  >
    <DocSection title="Semantic palette">
      <div class="grid gap-4 md:grid-cols-2">
        <div v-for="col in themeColumns" :key="col.key" :class="col.wrap">
          <p class="mb-1.5 text-3xs font-semibold tracking-wide text-muted-foreground/60 uppercase">
            {{ col.label }}
          </p>
          <div class="space-y-1.5 rounded-lg border border-border bg-card p-3">
            <div v-for="f in families" :key="f.fill" class="flex items-center gap-2">
              <span
                class="h-5 w-10 shrink-0 rounded border border-border"
                :style="{ background: `var(--${f.fill})` }"
              />
              <span
                class="h-5 w-5 shrink-0 rounded border border-border"
                :style="{ background: `color-mix(in srgb, var(--${f.fill}) 12%, transparent)` }"
              />
              <code class="font-mono text-3xs text-muted-foreground">--{{ f.fill }}</code>
              <span
                class="ml-auto text-2xs font-medium"
                :style="{ color: `var(--${f.text ?? f.fill})` }"
              >
                {{ f.sample }}
              </span>
              <ChevronRight
                v-if="f.glyph"
                class="size-3.5 shrink-0"
                :style="{ color: `var(--${f.fill})` }"
              />
            </div>
          </div>
        </div>
      </div>
      <template #notes>
        Each row is the rule system's full output: the hand-picked base,
        its 12% wash over the pane, the derived ink for text, and the base
        doubling as the glyph color. The -text values are oklch formulas
        the audit's contrast check evaluates; the dark theme derives its
        bases from the light literals with the same formula — no second
        table. The Dark column is a scoped .dark subtree, so both sides
        resolve live values without touching the app's theme pick.
      </template>
    </DocSection>
  </DocShell>
</template>
