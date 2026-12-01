<script setup lang="ts">
/**
 * Connections management as a window (re-entrant manager, same shell
 * class as settings): create/edit open the shell-level form (single
 * layer), so this window stays a pure list manager.
 */
import { useI18n } from 'vue-i18n'
import UiWindow from '@/components/ui/UiWindow.vue'
import ConnectionsList from './ConnectionsList.vue'
import type { ConnConfig } from '@/api/connection'

const emit = defineEmits<{ close: []; create: []; edit: [config: ConnConfig] }>()

const { t } = useI18n()
</script>

<template>
  <UiWindow :title="t('connections.title')" class="h-[34rem] w-[44rem]" @close="emit('close')">
    <ConnectionsList @create="emit('create')" @edit="emit('edit', $event)" />
  </UiWindow>
</template>
