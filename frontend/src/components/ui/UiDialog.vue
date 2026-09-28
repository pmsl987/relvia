<script setup lang="ts">
defineProps<{ title: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center">
    <div class="absolute inset-0 bg-black/40" @click="emit('close')" />
    <div class="relative w-[28rem] rounded-lg border border-border bg-card p-5 shadow-2">
      <h2 class="mb-4 text-base font-semibold">{{ title }}</h2>
      <slot />
    </div>
  </div>
</template>
