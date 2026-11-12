<script setup lang="ts">
/**
 * The transient notice: slides in from the bottom-right, self-dismisses.
 * A toast announces — the durable record stays where it belongs (the
 * footer readout), so nothing that must survive goes in here.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { TriangleAlert, X } from 'lucide-vue-next'

const props = withDefaults(defineProps<{ message: string; duration?: number }>(), {
  duration: 5000,
})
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
    enter-active-class="transition duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)]"
    enter-from-class="translate-y-4 opacity-0"
    leave-active-class="transition duration-150 ease-in"
    leave-to-class="translate-y-2 opacity-0"
  >
    <div
      v-if="visible"
      class="toast-attention fixed bottom-3 left-3 z-50 flex max-w-md items-start gap-1.5 rounded border border-error/40 bg-card px-2.5 py-2 text-xs text-error shadow-2"
    >
      <TriangleAlert class="mt-px size-3 shrink-0" />
      <span class="min-w-0 flex-1">{{ message }}</span>
      <button
        class="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
        @click="emit('close')"
      >
        <X class="size-3" />
      </button>
    </div>
  </Transition>
</template>
