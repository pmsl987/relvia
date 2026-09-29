<script setup lang="ts">
/**
 * Connections management as a desktop-style modal (D13): the main area
 * always belongs to the workspace.
 */
import { useI18n } from 'vue-i18n'
import UiDialog from '@/components/ui/UiDialog.vue'
import ConnectionsView from './ConnectionsView.vue'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
</script>

<template>
  <UiDialog :title="t('connections.title')" size="lg" @close="emit('close')">
    <ConnectionsView />
  </UiDialog>
</template>
