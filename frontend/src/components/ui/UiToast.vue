<script setup lang="ts">
/**
 * The transient notice: slides in from the bottom-left, self-dismisses.
 * A toast announces — the durable record stays where it belongs (the
 * footer readout), so nothing that must survive goes in here. Attention
 * pulses twice; success appears once and leaves.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, TriangleAlert, X } from 'lucide-vue-next'

const props = withDefaults(
  defineProps<{ message: string; duration?: number; tone?: 'attention' | 'success' }>(),
  {
    duration: 5000,
    tone: 'attention',
  },
)
const emit = defineEmits<{ close: [] }>()

const visible = ref(false)
let timer: number | undefined

onMounted(() => {
  visible.value = true
  timer = window.setTimeout(() => emit('close'), props.duration)
})
onBeforeUnmount(() => window.clearTimeout(timer))
</script>

<template>
  <Transition
    enter-active-class="transition duration-300 ease-back-out"
    enter-from-class="translate-y-4 opacity-0"
    leave-active-class="transition duration-150 ease-in"
    leave-to-class="translate-y-2 opacity-0"
  >
    <!-- the toast tier sits above the modal scrim (z-50): a notice
         stays readable and its close stays clickable while a dialog
         is open -->
    <div
      v-if="visible"
      class="fixed bottom-3 left-3 z-60 flex max-w-md items-start gap-1.5 rounded border bg-card px-3 py-2 text-xs shadow-2"
      :class="[
        tone === 'success'
          ? 'border-success/40 text-success-text'
          : 'toast-attention border-error/40 text-error-text',
      ]"
    >
      <Check v-if="tone === 'success'" class="mt-px size-3 shrink-0" />
      <TriangleAlert v-else class="mt-px size-3 shrink-0" />
      <span class="min-w-0 flex-1 select-text">{{ message }}</span>
      <button
        class="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
        @click="emit('close')"
      >
        <X class="size-3" />
      </button>
    </div>
  </Transition>
</template>
