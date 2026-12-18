<script setup lang="ts">
import { ref } from 'vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'

const small = ref(false)
const medium = ref(false)
const large = ref(false)
const name = ref('orders')
</script>

<template>
  <DocShell name="Dialog" purpose="Modal layer (L2 elevation): solid card with a title bar; Escape and the corner X close.">
    <DocSection title="Sizes">
      <div class="flex gap-2">
        <UiButton variant="default" size="sm" @click="small = true">sm — compact form</UiButton>
        <UiButton variant="default" size="sm" @click="medium = true">md — two-column form</UiButton>
        <UiButton variant="default" size="sm" @click="large = true">lg — content table</UiButton>
      </div>
      <UiDialog v-if="small" title="Rename" size="sm" @close="small = false">
        <div class="flex items-end gap-2">
          <UiInput v-model="name" mono placeholder="table name" />
          <UiButton variant="primary" @click="small = false">Save</UiButton>
        </div>
      </UiDialog>
      <UiDialog v-if="medium" title="Connection" size="md" @close="medium = false">
        <div class="flex gap-6">
          <div class="flex w-32 shrink-0 flex-col gap-1 border-r border-border pr-4">
            <span class="flex items-center gap-2 rounded bg-accent/60 px-2 py-1.5 text-sm">
              <UiDriverIcon driver="mysql" state="brand" class="size-4" />
              MySQL
            </span>
          </div>
          <div class="min-w-0 flex-1 space-y-3">
            <UiInput :model-value="name" size="md" placeholder="name" />
            <UiInput :model-value="name" size="md" mono placeholder="host" />
          </div>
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
        sm (28rem) for compact forms, md (40rem) for two-column forms,
        lg (56rem) for content that needs a table. Escape, the corner
        X and the overlay close; forms apply immediately, a danger
        confirm answers through its verb pair.
      </template>
    </DocSection>
  </DocShell>
</template>
