<script setup lang="ts">
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
</script>

<template>
  <DocShell name="Button" purpose="The action control. Variant encodes weight, not color decoration.">
    <DocSection title="Variants × sizes">
      <div class="flex flex-wrap items-center gap-2">
        <UiButton variant="primary">primary</UiButton>
        <UiButton variant="default">default</UiButton>
        <UiButton variant="ghost">ghost</UiButton>
        <UiButton variant="danger">danger</UiButton>
        <UiButton variant="primary" disabled>disabled</UiButton>
      </div>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <UiButton variant="primary" size="sm">primary sm</UiButton>
        <UiButton variant="default" size="sm">default sm</UiButton>
        <UiButton variant="ghost" size="sm">ghost sm</UiButton>
        <UiButton variant="danger" size="sm">danger sm</UiButton>
      </div>
      <template #notes>
        primary: one per view — the single forward action. default: secondary
        actions in dialogs and forms. ghost: chrome strips only (toolbars,
        tab bars) — never inside a dialog body. danger: irreversible
        operations, always with a confirming step. sm lives in h-7 chrome;
        md in dialogs.
      </template>
    </DocSection>
  </DocShell>
</template>
