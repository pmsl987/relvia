<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'

const open = ref(false)
</script>

<template>
  <DocShell name="Overlay" purpose="Busy scrim over a bounded pane — loads and long operations, not modality.">
    <DocSection title="Live">
      <div class="relative flex h-24 items-center justify-center rounded-md border border-border bg-card text-xs text-muted-foreground">
        pane content
        <UiOverlay v-if="open">loading…</UiOverlay>
      </div>
      <div class="mt-2">
        <UiButton variant="default" size="sm" @click="open = !open">toggle overlay</UiButton>
      </div>
      <template #notes>
        Bounds to its parent (relative), unlike a dialog which owns the
        screen. Use for in-place busy states where the pane must stay
        visible under the scrim.
      </template>
    </DocSection>
  </DocShell>
</template>
