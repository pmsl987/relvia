<script setup lang="ts">
import { GitBranch, KeyRound } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiBadge from '@/components/ui/UiBadge.vue'
</script>

<template>
  <DocShell name="Badge" purpose="Inline metadata label — key chips and relation markers inside dense surfaces.">
    <DocSection title="Variants">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-2xs">primary</span>
        <UiBadge variant="primary"><KeyRound class="size-2.5" /> PK</UiBadge>
        <span class="text-2xs">info</span>
        <UiBadge variant="info"><GitBranch class="size-2.5" /> FK</UiBadge>
        <span class="text-2xs">muted</span>
        <UiBadge variant="muted">muted</UiBadge>
      </div>
      <template #notes>
        Metadata only: never carries an action, never appears in bulk. One badge
        per row cell at most — more means the surface needs a column, not badges.
      </template>
    </DocSection>
  </DocShell>
</template>
