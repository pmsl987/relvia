<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiWindow from '@/components/ui/UiWindow.vue'

const open = ref(false)
</script>

<template>
  <DocShell
    name="Window"
    purpose="Window-style modal shell for heavy surfaces (settings, connection forms): header bar with close button, backdrop that only dims, focus trapped inside."
  >
    <DocSection title="Live">
      <UiButton variant="default" size="sm" @click="open = true">open window</UiButton>
      <UiWindow
        v-if="open"
        title="Connection"
        class="h-48 w-[40rem]"
        @close="open = false"
      >
        <div class="flex flex-1 items-center justify-center text-xs text-muted-foreground">
          content column — geometry from the caller's class
        </div>
      </UiWindow>
      <template #notes>
        The backdrop only dims (no blur, no dismiss) — a window closes
        via the corner X or Escape; Tab cycles inside. Dragging the
        header moves the window (clamped to the viewport; reopening
        re-centers). The header slot replaces the title area only —
        the corner X is always the shell's (the settings page aligns
        its title with the nav column that way). Prompts and confirms
        are Dialogs, not Windows.
      </template>
    </DocSection>
  </DocShell>
</template>
