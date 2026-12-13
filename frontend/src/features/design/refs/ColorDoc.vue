<script setup lang="ts">
/**
 * Color reference (#/dev/design → Foundations → Color): the semantic
 * palette as live tokens in both themes, and the pending green-family
 * candidates rendered through the proposed derivation rules (12% wash,
 * one-step-darker ink, glyph = base). A display page — it edits and
 * persists nothing.
 */
import { ChevronRight } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'

interface Family {
  fill: string
  text?: string
  icon?: string
  sample: string
}

// Token names, not hex values: the samples read the live variables, so
// stylesheet retunes keep flowing through without stale labels.
const families: Family[] = [
  { fill: 'success', text: 'success-text', icon: 'success-icon', sample: 'Synced' },
  { fill: 'warning', text: 'warning-text', sample: 'Slow link' },
  { fill: 'error', text: 'error-text', sample: 'Failed' },
  { fill: 'info', text: 'info-text', sample: 'Read only' },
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

// The green decision still open after the surface rebuild: both
// candidates already ship in the product, so neither inherits the old
// verdicts that were made against the bluish chrome.
const candidates = [
  { value: '#10b981', label: 'Emerald — the fill green today' },
  { value: '#16a34a', label: 'True green — the glyph green today' },
]

// The proposed derivation, previewed with literal candidates because
// the tokens do not carry the rule yet: wash = 12% of the base over
// the pane (adapts to both themes on its own), ink = one lightness
// step down in light and the lightened base itself in dark, glyph =
// the base. Offsets are indicative until the cut lands.
const washOf = (c: string): string => `color-mix(in srgb, ${c} 12%, transparent)`
const inkOf = (c: string): string => `oklch(from ${c} calc(l - 0.2) c h)`
const darkBaseOf = (c: string): string => `oklch(from ${c} calc(min(l + 0.12, 1)) calc(c * 0.85) h)`
</script>

<template>
  <DocShell
    name="Color"
    purpose="The semantic palette as live tokens, light and dark side by side, plus the open green-family decision previewed through the proposed derivation rules."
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
              <code class="font-mono text-3xs text-muted-foreground">--{{ f.fill }}</code>
              <span
                class="ml-auto text-2xs font-medium"
                :style="{ color: `var(--${f.text ?? f.fill})` }"
              >
                {{ f.sample }}
              </span>
              <ChevronRight
                v-if="f.icon"
                class="size-3.5 shrink-0"
                :style="{ color: `var(--${f.icon})` }"
              />
            </div>
          </div>
        </div>
      </div>
      <template #notes>
        Panes are the real tokens (bg-card) in each theme — the Dark column is a
        scoped .dark subtree, so both sides resolve live values without touching
        the app's theme pick. Success is the only family with a dedicated glyph
        slot; badge backs are 15% alpha of the fill (see the Badge page).
      </template>
    </DocSection>

    <DocSection title="Green candidates">
      <div class="space-y-5">
        <div v-for="cand in candidates" :key="cand.value">
          <div class="mb-1.5 flex items-center gap-2">
            <span
              class="h-5 w-10 shrink-0 rounded border border-border"
              :style="{ background: cand.value }"
            />
            <code class="font-mono text-3xs text-muted-foreground">{{ cand.value }}</code>
            <span class="text-3xs text-muted-foreground">{{ cand.label }}</span>
          </div>
          <div class="grid gap-2 sm:grid-cols-2">
            <div class="space-y-1.5 rounded-lg border border-border bg-card p-2.5">
              <p class="text-3xs font-semibold tracking-wide text-muted-foreground/60 uppercase">
                Light
              </p>
              <span
                class="inline-flex items-center gap-1 rounded px-1 text-3xs font-semibold"
                :style="{ background: washOf(cand.value), color: inkOf(cand.value) }"
              >
                Synced
              </span>
              <div class="flex items-center gap-2">
                <span class="text-2xs font-medium" :style="{ color: inkOf(cand.value) }">Synced</span>
                <ChevronRight class="ml-auto size-3.5" :style="{ color: cand.value }" />
              </div>
            </div>
            <div class="dark space-y-1.5 rounded-lg border border-border bg-card p-2.5">
              <p class="text-3xs font-semibold tracking-wide text-muted-foreground/60 uppercase">
                Dark
              </p>
              <span
                class="inline-flex items-center gap-1 rounded px-1 text-3xs font-semibold"
                :style="{ background: washOf(cand.value), color: darkBaseOf(cand.value) }"
              >
                Synced
              </span>
              <div class="flex items-center gap-2">
                <span class="text-2xs font-medium" :style="{ color: darkBaseOf(cand.value) }">
                  Synced
                </span>
                <ChevronRight class="ml-auto size-3.5" :style="{ color: darkBaseOf(cand.value) }" />
              </div>
            </div>
          </div>
        </div>
      </div>
      <template #notes>
        Each candidate rendered as the whole family the rule system would ship:
        wash = 12% of the base over the pane, ink = one lightness step down in
        light and the lightened base itself in dark, glyph = the base. Offsets
        are indicative; the contrast check pins them when the cut lands. In the
        new system the glyph and the fill share one hue — today they are these
        two different greens.
      </template>
    </DocSection>
  </DocShell>
</template>
