<script setup lang="ts">
/**
 * Connections management as a desktop-style modal (D13): the main area
 * always belongs to the workspace. Create/edit open the shell-level
 * form (single layer), so this panel stays a pure list manager.
 */
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import ConnectionsView from './ConnectionsView.vue'
import type { ConnConfig } from '@/api/connection'

const emit = defineEmits<{ close: []; create: []; edit: [config: ConnConfig] }>()

const { t } = useI18n()
</script>

<template>
  <UiDialog :title="t('connections.title')" size="lg" @close="emit('close')">
    <ConnectionsView @create="emit('create')" @edit="emit('edit', $event)" />
  </UiDialog>
</template>
