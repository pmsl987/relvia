<script setup lang="ts">
/**
 * Living catalog of the ui primitives (#/dev/ui). The single place to
 * verify the design language: every variant renders here, so drift in
 * any primitive is visible side by side.
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiDialog from '@/components/ui/UiDialog.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiOverlay from '@/components/ui/UiOverlay.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { GitBranch, KeyRound, Table as TableIcon } from 'lucide-vue-next'

const { t } = useI18n()
const dialogOpen = ref(false)
const overlayOpen = ref(false)
const sampleText = ref('sample')
</script>

<template>
  <main class="h-full overflow-auto p-6 text-sm">
    <h1 class="mb-1 text-lg font-semibold">UI Catalog</h1>
    <p class="mb-6 text-xs text-muted-foreground">
      {{ t('uiCatalog.hint') }}
    </p>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Button
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiButton variant="primary">primary</UiButton>
        <UiButton variant="default">default</UiButton>
        <UiButton variant="ghost">ghost</UiButton>
        <UiButton variant="danger">danger</UiButton>
        <UiButton variant="primary" disabled>disabled</UiButton>
        <UiButton variant="ghost" size="sm">ghost sm</UiButton>
        <UiButton variant="default" size="sm">default sm</UiButton>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Input / Select
      </h2>
      <div class="grid max-w-xl grid-cols-2 gap-3">
        <UiInput v-model="sampleText" placeholder="standard" />
        <UiInput v-model="sampleText" mono placeholder="mono" />
        <UiInput v-model="sampleText" compact placeholder="compact" />
        <UiSelect
          v-model="sampleText"
          :options="[{ value: 'sample', label: 'select (custom dropdown)' }]"
          compact
        />
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Badge
      </h2>
      <div class="flex flex-wrap items-center gap-2">
        <UiBadge variant="primary"><KeyRound class="size-2.5" /> PK</UiBadge>
        <UiBadge variant="info"><GitBranch class="size-2.5" /> FK</UiBadge>
        <UiBadge variant="muted">muted</UiBadge>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Icons
      </h2>
      <div class="flex items-center gap-3 text-muted-foreground">
        <TableIcon class="size-3" />
        <span class="text-[10px]">size-3 树/行内</span>
      </div>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Overlay
      </h2>
      <div class="relative mb-2 flex h-24 items-center justify-center rounded-md border border-border text-xs text-muted-foreground">
        content beneath
        <UiOverlay v-if="overlayOpen">
          <span class="text-xs text-muted-foreground">overlay content</span>
        </UiOverlay>
      </div>
      <UiButton variant="default" size="sm" @click="overlayOpen = !overlayOpen">toggle overlay</UiButton>
    </section>

    <section class="mb-6">
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Resize handle
      </h2>
      <div class="flex h-16 items-stretch gap-0 rounded-md border border-border">
        <div class="flex w-40 items-center justify-center text-xs text-muted-foreground">panel</div>
        <UiResizeHandle direction="col" />
        <div class="flex w-40 items-center justify-center text-xs text-muted-foreground">panel</div>
      </div>
    </section>

    <section>
      <h2 class="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Dialog
      </h2>
      <UiButton variant="default" @click="dialogOpen = true">open dialog</UiButton>
      <UiDialog v-if="dialogOpen" title="Dialog" @close="dialogOpen = false">
        <p class="text-sm text-muted-foreground">dialog content</p>
      </UiDialog>
    </section>
  </main>
</template>
