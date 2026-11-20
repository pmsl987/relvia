<script setup lang="ts">
/**
 * ER canvas form reference. Two styling regimes meet here and both are
 * pinned: node cards are ordinary Vue/Tailwind (tokens inherit), while
 * edges are X6 SVG — colors live in style.css as er-edge-* classes, so
 * the sample SVG below uses the same classes the live graph does and
 * stays in sync by construction.
 */
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import { KeyRound } from 'lucide-vue-next'

const notes = [
  'Node cards: Vue components inside the X6 DOM — plain Tailwind tokens, theme inherits',
  'Edges: X6 SVG attrs carry geometry only (width, dash, marker size); colors come from the er-edge-* classes in style.css',
  'Grid dots are the one snapshot color (X6 draws them into an inline background-image CSS cannot reach)',
  'Interaction states stay geometric: hover/selected raise strokeWidth (2.5/3), never a color switch',
]
</script>

<template>
  <DocShell name="ER canvas" purpose="Table cards and relation edges: the two styling regimes of the canvas, pinned as real DOM.">
    <DocSection title="Node card">
      <div class="flex max-w-2xl flex-wrap gap-4">
        <!-- card form, same classes as ErTableNode -->
        <div class="w-48 overflow-hidden rounded border border-border bg-card text-2xs shadow-1">
          <div class="flex h-7 items-center gap-1 border-b border-border bg-muted/60 px-2 font-mono font-medium">
            <span class="truncate">orders</span>
            <span class="shrink-0 rounded bg-info/15 px-1 text-4xs font-semibold text-info-text">dev</span>
            <span class="ml-auto shrink-0 text-4xs text-muted-foreground">7</span>
          </div>
          <div class="divide-y divide-muted-foreground/15">
            <div class="flex h-[19px] items-center gap-1 px-2 font-mono bg-primary/15">
              <span class="size-1 shrink-0 rounded-full bg-primary" />
              <span class="font-semibold">user_id</span>
              <KeyRound class="size-2.5 shrink-0 text-warning-text" />
            </div>
            <div class="flex h-[19px] items-center gap-1 px-2 font-mono">
              <span class="font-semibold">id</span>
              <KeyRound class="size-2.5 shrink-0 text-warning-text" />
            </div>
            <div class="flex h-[19px] items-center px-2 font-mono text-muted-foreground">amount</div>
            <div class="flex h-[19px] items-center px-2 font-mono text-muted-foreground">created_at</div>
            <div class="flex h-[19px] items-center gap-1 px-2 font-mono text-muted-foreground/70">+3 more</div>
          </div>
        </div>
      </div>
      <template #notes>
        w-48 card, h-7 header (muted band, connection badge, column
        count), 19px mono rows. Connected columns tint primary/15 with a
        dot; PKs carry the key glyph in warning tone; folded columns
        collapse into a "+N more" row that also anchors their edges.
      </template>
    </DocSection>

    <DocSection title="Edges">
      <!-- real classes from style.css: the sample and the live graph
           share one color source -->
      <svg viewBox="0 0 560 130" class="w-full max-w-2xl">
        <!-- fk edge: muted, dashed, source dot + target arrowhead -->
        <g class="er-edge er-edge-fk">
          <path class="er-edge-line" d="M24 30 C 150 30, 240 30, 500 30" stroke-width="1.5" stroke-dasharray="4 3" />
          <circle class="er-marker-muted" cx="24" cy="30" r="3" />
          <path class="er-marker-muted" d="M 506 26 L 514 30 L 506 34 z" />
          <text class="er-edge-label-text" x="120" y="22">N</text>
          <text class="er-edge-label-text" x="420" y="22">1</text>
        </g>
        <!-- manual edge: primary, solid, dots both ends -->
        <g class="er-edge er-edge-manual">
          <path class="er-edge-line" d="M24 78 C 150 78, 240 78, 500 78" stroke-width="1.5" />
          <circle class="er-marker-primary" cx="24" cy="78" r="3" />
          <circle class="er-marker-primary" cx="500" cy="78" r="3" />
          <text class="er-edge-label-text" x="120" y="70">1</text>
          <text class="er-edge-label-text" x="420" y="70">N</text>
        </g>
        <!-- preview edge while connecting: primary, long dash -->
        <g class="er-edge er-edge-preview">
          <path class="er-edge-line" d="M24 116 C 150 116, 240 116, 500 116" stroke-width="1.5" stroke-dasharray="5 3" />
        </g>
      </svg>
      <template #notes>
        fk edges read as metadata (muted, dashed, arrowhead at the parent
        side); manual relations claim primary. Cardinality labels ride
        the edge in 9px mono. Switch the theme — these sample edges
        re-resolve exactly like the live canvas, one CSS source.
      </template>
    </DocSection>

    <DocSection title="Mechanics">
      <ul class="mb-2 max-w-2xl list-disc space-y-1 pl-4 text-xs text-muted-foreground">
        <li v-for="note in notes" :key="note">{{ note }}</li>
      </ul>
    </DocSection>
  </DocShell>
</template>
