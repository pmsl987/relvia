<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopover from '@/components/ui/UiPopover.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'

const open = ref(false)
const checked = ref('name')
const columns = ['name', 'email', 'created_at', 'status']
</script>

<template>
  <DocShell
    name="Popover"
    purpose="Panel anchored to its trigger (L1 elevation). Outside click and Escape close it."
  >
    <DocSection title="Live (anchored, align right)">
      <UiPopover v-model:open="open" align="right" width="10rem">
        <template #trigger>
          <UiButton variant="default" size="sm">columns</UiButton>
        </template>
        <UiPopoverItem
          v-for="column in columns"
          :key="column"
          mono
          @click="checked = column"
        >
          <span class="w-3">{{ checked === column ? '✓' : '' }}</span>
          {{ column }}
        </UiPopoverItem>
      </UiPopover>
      <template #notes>
        Use when the panel belongs to a visible trigger (column visibility,
        pickers). Use PopoverMenu instead when the menu opens from global
        coordinates (right-click, top bar) — no trigger element exists to
        anchor to.
      </template>
    </DocSection>
  </DocShell>
</template>
