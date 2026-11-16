<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiInput from '@/components/ui/UiInput.vue'

const standard = ref('users.email')
const compact = ref('status = active')
</script>

<template>
  <DocShell name="Input" purpose="Single-line text field. mono and compact adapt it to data surfaces and chrome.">
    <DocSection title="Forms">
      <div class="grid max-w-xl gap-3">
        <div class="grid grid-cols-2 gap-3">
          <UiInput v-model="standard" size="md" placeholder="label" />
          <UiInput v-model="standard" size="md" mono placeholder="identifier" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <UiInput v-model="standard" placeholder="label" />
          <UiInput v-model="standard" mono placeholder="identifier" />
        </div>
      </div>
      <template #notes>
        mono: identifiers, SQL fragments, connection params — anything the
        database sees. Plain: names and labels. md (top): modal forms —
        text-sm reads as a primary task surface. sm (bottom): dense panels
        and toolbars.
      </template>
    </DocSection>
    <DocSection title="Chrome-embedded (compact)">
      <div class="flex max-w-xl items-center gap-2 rounded border border-border bg-background p-1">
        <UiInput v-model="compact" compact mono placeholder="filter" class="flex-1" />
        <UiButton variant="primary" size="sm">Run</UiButton>
      </div>
      <template #notes>
        compact drops the border for fields embedded in a bar that already
        provides the frame (the filter bar pattern).
      </template>
    </DocSection>
  </DocShell>
</template>
