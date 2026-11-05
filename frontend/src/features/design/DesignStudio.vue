<script setup lang="ts">
/**
 * Design studio (#/dev/design): the shape layer of the design system.
 * Each domain renders its proposed product form with real primitives —
 * a form is accepted here first, then implemented in the live shell.
 * The catalog (#/dev/ui) covers the primitive layer below this one.
 */
import { computed, ref } from 'vue'
import HeaderShape from './shapes/HeaderShape.vue'
import SettingsShape from './shapes/SettingsShape.vue'
import DensityRuler from './shapes/DensityRuler.vue'

const domains = [
  { key: 'header', label: 'Top bar', component: HeaderShape },
  { key: 'settings', label: 'Settings page', component: SettingsShape },
  { key: 'density', label: 'Density scale', component: DensityRuler },
] as const

const active = ref<(typeof domains)[number]['key']>('header')
const activeDomain = computed(() => domains.find((d) => d.key === active.value) ?? domains[0])
</script>

<template>
  <div class="flex h-screen bg-background text-foreground">
    <nav class="flex w-44 shrink-0 flex-col gap-0.5 border-r border-border p-2">
      <p class="mb-2 px-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
        Design Studio
      </p>
      <button
        v-for="domain in domains"
        :key="domain.key"
        class="cursor-pointer rounded-sm px-1.5 py-1 text-left text-xs"
        :class="
          domain.key === active
            ? 'bg-accent font-medium text-foreground'
            : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
        "
        @click="active = domain.key"
      >
        {{ domain.label }}
      </button>
      <p class="mt-auto px-1.5 text-3xs leading-4 text-muted-foreground/60">
        Proposed forms, accepted here before implementation.
      </p>
    </nav>
    <main class="min-w-0 flex-1 overflow-auto">
      <component :is="activeDomain.component" />
    </main>
  </div>
</template>
