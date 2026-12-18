<script setup lang="ts">
/**
 * Segmented control reference: mutually exclusive choices with every
 * option visible alongside its muted hint, nothing hidden in a
 * dropdown.
 */
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { SegmentedOption } from '@/components/ui/UiSegmented.vue'

const scope = ref('all')
const format = ref('csv')
const long = ref('visible')
const many = ref('csv')

const SCOPE_OPTIONS: SegmentedOption[] = [
  { value: 'all', label: 'All matching', hint: '12,348' },
  { value: 'page', label: 'Current page', hint: '200' },
]
const FORMAT_OPTIONS: SegmentedOption[] = [
  { value: 'csv', label: 'csv' },
  { value: 'json', label: 'json' },
  { value: 'xlsx', label: 'xlsx', hint: 'planned', disabled: true },
]
const LONG_OPTIONS: SegmentedOption[] = [
  { value: 'visible', label: 'Visible columns only', hint: '4/12' },
  { value: 'all', label: 'Every column of the table', hint: '12' },
]
const MANY_OPTIONS: SegmentedOption[] = [
  { value: 'csv', label: 'csv' },
  { value: 'json', label: 'json' },
  { value: 'xlsx', label: 'xlsx' },
  { value: 'sql', label: 'sql' },
  { value: 'xml', label: 'xml' },
  { value: 'html', label: 'html' },
]
</script>

<template>
  <DocShell
    name="Segmented"
    purpose="Mutually exclusive choices with every option visible, each carrying a muted count or badge hint — one row holds about three; longer sets wrap; open-ended sets belong to UiSelect."
  >
    <DocSection title="Two options with counts">
      <UiSegmented v-model="scope" :options="SCOPE_OPTIONS" />
      <template #notes>
        The scope-axis case: both counts stay visible at all times, so
        the two promises compare without opening anything.
      </template>
    </DocSection>

    <DocSection title="Three options, one planned">
      <UiSegmented v-model="format" :options="FORMAT_OPTIONS" />
      <template #notes>
        A disabled option stays in the row: what is not available yet
        remains visible rather than disappearing.
      </template>
    </DocSection>

    <DocSection title="A growing set wraps">
      <div class="max-w-sm">
        <UiSegmented v-model="many" wrap :options="MANY_OPTIONS" />
      </div>
      <template #notes>
        The wrap form: options flow to further rows at the host's
        width instead of shrinking or hiding — every option stays
        visible for sets past three (the export format axis).
      </template>
    </DocSection>

    <DocSection title="Whole control disabled">
      <UiSegmented
        model-value="a"
        :options="[
          { value: 'a', label: 'alpha' },
          { value: 'b', label: 'beta' },
        ]"
        disabled
      />
    </DocSection>

    <DocSection title="Long labels truncate inside the control">
      <div class="max-w-xs">
        <UiSegmented v-model="long" :options="LONG_OPTIONS" />
      </div>
      <template #notes>
        Constrain the host, not the control — the segments shrink and
        the labels truncate rather than wrapping.
      </template>
    </DocSection>
  </DocShell>
</template>
