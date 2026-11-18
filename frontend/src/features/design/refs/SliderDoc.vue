<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiSlider from '@/components/ui/UiSlider.vue'

const density = ref(12)
const zoom = ref(100)
</script>

<template>
  <DocShell name="Slider" purpose="Continuous numeric pick. Range input on accent-primary; the caller owns the label and the value readout.">
    <DocSection title="States">
      <div class="flex max-w-xl flex-col gap-4">
        <div class="flex items-center gap-3">
          <UiSlider v-model="density" :min="10" :max="14" class="w-40" />
          <span class="w-10 font-mono text-2xs text-muted-foreground">{{ density }}px</span>
        </div>
        <div class="flex items-center gap-3">
          <UiSlider v-model="zoom" :min="80" :max="150" :step="5" class="w-40" />
          <span class="w-10 font-mono text-2xs text-muted-foreground">{{ zoom }}%</span>
        </div>
        <div class="flex items-center gap-3 opacity-50">
          <UiSlider :model-value="3" :min="0" :max="10" disabled class="w-40" />
          <span class="font-mono text-2xs text-muted-foreground">disabled</span>
        </div>
      </div>
      <template #notes>
        accent-primary carries the filled track and thumb (the same
        language as the checkbox); the value readout next to it is the
        caller's, not the control's.
      </template>
    </DocSection>
  </DocShell>
</template>
