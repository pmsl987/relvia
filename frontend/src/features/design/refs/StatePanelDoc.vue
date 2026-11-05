<script setup lang="ts">
import { ref } from 'vue'
import { TriangleAlert } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiStatePanel from '@/components/ui/UiStatePanel.vue'

const actions = ref(0)
</script>

<template>
  <DocShell name="State Panel" purpose="Full-pane states: empty, loading, error. Never a blank rectangle.">
    <DocSection title="Neutral">
      <div class="h-24 overflow-hidden rounded-md border border-border">
        <UiStatePanel message="no results yet — run a statement" />
      </div>
    </DocSection>
    <DocSection title="Error (mono, action)">
      <div class="h-32 overflow-hidden rounded-md border border-border">
        <UiStatePanel
          :icon="TriangleAlert"
          message="Error 1054: Unknown column 'status' in 'where clause'"
          tone="error"
          mono
          action-label="run again"
          @action="actions++"
        />
      </div>
      <p class="mt-1 text-3xs text-muted-foreground/60">action fired {{ actions }}×</p>
      <template #notes>
        mono for server messages (they quote SQL); plain for UI states.
        error tone only — success states are data, not panels. action-label
        gives the primary retry path directly in the panel.
      </template>
    </DocSection>
  </DocShell>
</template>
