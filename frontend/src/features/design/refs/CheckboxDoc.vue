<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiCheckbox from '@/components/ui/UiCheckbox.vue'

const pinned = ref(true)
const plain = ref(false)
</script>

<template>
  <DocShell name="Checkbox" purpose="Boolean toggle with a label. The only boolean form control; label rides the default slot.">
    <DocSection title="States">
      <div class="flex max-w-xl flex-col gap-2">
        <UiCheckbox v-model="pinned">Read-only connection</UiCheckbox>
        <UiCheckbox v-model="plain">Plain option</UiCheckbox>
        <UiCheckbox :model-value="true" disabled>Disabled, checked</UiCheckbox>
      </div>
      <template #notes>
        accent-primary carries the checked state; the label text is part of
        the hit target (the whole row toggles).
      </template>
    </DocSection>
  </DocShell>
</template>
