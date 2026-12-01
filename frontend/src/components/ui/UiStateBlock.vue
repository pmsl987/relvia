<script setup lang="ts">
/**
 * Panel-level state pattern (pattern layer): the centered
 * icon-message-action block shared by error, empty, and quiet states
 * (a cancelled run, no results). `tone` picks the coloring; the action
 * renders as a standard retry-looking ghost button.
 */
import type { Component } from 'vue'
import { RotateCw } from 'lucide-vue-next'
import UiButton from './UiButton.vue'

withDefaults(
  defineProps<{
    icon?: Component
    message: string
    tone?: 'neutral' | 'error'
    mono?: boolean
    actionLabel?: string
  }>(),
  { tone: 'neutral', mono: false, actionLabel: '', icon: undefined },
)

const emit = defineEmits<{ action: [] }>()
</script>

<template>
  <div class="flex flex-1 items-center justify-center p-6">
    <div class="flex max-w-lg flex-col items-center gap-2 text-center">
      <component
        :is="icon"
        v-if="icon"
        class="size-5"
        :class="tone === 'error' ? 'text-error-text' : 'text-muted-foreground'"
      />
      <p
        class="select-text break-words text-xs"
        :class="[
          tone === 'error' || mono ? 'font-mono' : '',
          tone === 'error' ? 'text-error-text' : 'text-muted-foreground',
        ]"
      >
        {{ message }}
      </p>
      <UiButton v-if="actionLabel" variant="ghost" size="sm" @click="emit('action')">
        <RotateCw class="size-3" />
        <span>{{ actionLabel }}</span>
      </UiButton>
    </div>
  </div>
</template>
