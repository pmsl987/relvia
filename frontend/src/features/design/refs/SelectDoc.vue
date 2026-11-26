<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiSelect from '@/components/ui/UiSelect.vue'

const field = ref('1000')
const ghost = ref('utf8mb4')
const micro = ref('asc')
const fit = ref('500')
const options = [
  { value: '200', label: '200' },
  { value: '500', label: '500' },
  { value: '1000', label: '1000' },
]
</script>

<template>
  <DocShell name="Select" purpose="Single-choice dropdown. field is the form control; ghost is the chrome-strip form.">
    <DocSection title="Field">
      <div class="grid max-w-xl grid-cols-2 gap-3">
        <UiSelect v-model="field" :options="options" compact placeholder="rows per page" />
        <UiSelect v-model="fit" :options="options" compact fit-content placeholder="fixed width" />
      </div>
      <template #notes>
        fitContent pins the button to the widest option — switching values
        never resizes the control (use wherever the strip must not jitter:
        page-size selectors, charset pickers).
      </template>
    </DocSection>
    <DocSection title="Ghost (chrome)">
      <div class="flex w-fit items-center gap-2 rounded bg-card px-2 py-1">
        <span class="text-3xs text-muted-foreground">toolbar →</span>
        <UiSelect v-model="ghost" variant="ghost" :options="[{ value: 'utf8mb4', label: 'utf8mb4' }, { value: 'latin1', label: 'latin1' }]" class="w-28" />
        <UiSelect v-model="micro" variant="ghost" size="2xs" :options="[{ value: 'asc', label: 'ASC' }, { value: 'desc', label: 'DESC' }]" class="w-16" />
      </div>
      <template #notes>
        ghost surfaces no box: it reads as text until hovered, for toolbars
        and breadcrumbs where a boxed control would break the strip's rhythm.
        Its chevron hides with the same grammar — it appears only on hover,
        hugging the label; the field form keeps the chevron pinned right.
        size 2xs is the embedded micro tier: a mono trigger at the
        content size with an h-6 box (the popover inputs' own height),
        its option list a tier below at text-3xs — the popover word
        lists' own tier.
      </template>
    </DocSection>
  </DocShell>
</template>
