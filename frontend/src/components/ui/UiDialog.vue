<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

withDefaults(
  defineProps<{
    title: string
    /** sm 28rem (forms), lg 56rem (content tables). */
    size?: 'sm' | 'lg'
  }>(),
  { size: 'sm' },
)
const emit = defineEmits<{ close: [] }>()

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center">
    <div class="absolute inset-0 bg-black/40" @click="emit('close')" />
    <div
      class="relative rounded-lg border border-border bg-card p-5 shadow-2"
      :class="size === 'lg' ? 'max-w-[min(56rem,92vw)]' : 'max-w-[min(28rem,92vw)]'"
    >
      <h2 class="mb-4 text-base font-semibold">{{ title }}</h2>
      <slot />
    </div>
  </div>
</template>
