<script setup lang="ts">
import { ref } from 'vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'

const small = ref(false)
const large = ref(false)
const name = ref('orders')
</script>

<template>
  <DocShell name="Dialog" purpose="Modal layer (L2 elevation): solid card, Escape closes, focus stays inside.">
    <DocSection title="Sizes">
      <div class="flex gap-2">
        <UiButton variant="default" size="sm" @click="small = true">sm — form</UiButton>
        <UiButton variant="default" size="sm" @click="large = true">lg — content table</UiButton>
      </div>
      <UiDialog v-if="small" title="Rename" size="sm" @close="small = false">
        <div class="flex items-end gap-2">
          <UiInput v-model="name" mono placeholder="table name" />
          <UiButton variant="primary" @click="small = false">Save</UiButton>
        </div>
      </UiDialog>
      <UiDialog v-if="large" title="Columns" size="lg" @close="large = false">
        <table class="w-full font-mono text-2xs">
          <thead>
            <tr class="border-b border-border text-left text-3xs text-muted-foreground">
              <th class="py-1 font-semibold">column</th>
              <th class="py-1 font-semibold">type</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in [['id', 'UNSIGNED BIGINT'], ['email', 'VARCHAR(255)']]" :key="row[0]">
              <td class="py-1">{{ row[0] }}</td>
              <td class="py-1 text-muted-foreground">{{ row[1] }}</td>
            </tr>
          </tbody>
        </table>
      </UiDialog>
      <template #notes>
        sm (28rem) for forms, lg (56rem) for content that needs a table.
        Escape and the overlay close; no OK/Cancel pair — actions apply
        immediately.
      </template>
    </DocSection>
  </DocShell>
</template>
