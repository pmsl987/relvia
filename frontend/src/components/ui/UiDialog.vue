<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { X } from 'lucide-vue-next'

withDefaults(
  defineProps<{
    title: string
    /** sm 28rem (compact forms), md 40rem (two-column forms), lg 56rem
     *  (content tables). */
    size?: 'sm' | 'md' | 'lg'
    /** Danger confirms stay up until explicitly answered — a stray
     *  backdrop click must not dismiss them. Escape still closes. */
    dismissable?: boolean
  }>(),
  { size: 'sm', dismissable: true },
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
    <!-- the scrim dims, it does not frost — desktop modals dim what
         sits behind them; blur stays a popover-surface treatment -->
    <div
      class="absolute inset-0 bg-black/25"
      @click="dismissable && emit('close')"
    />
    <!-- the window shell's chrome without its behaviors: the title
         bar and corner X read as the modal they are — no drag, no
         teleport, the heavier scrim stays. The X answers cancel, the
         same answer as Escape -->
    <div
      class="relative flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-3"
      :class="
        size === 'lg'
          ? 'max-w-[min(56rem,92vw)]'
          : size === 'md'
            ? 'max-w-[min(40rem,92vw)]'
            : 'max-w-[min(28rem,92vw)]'
      "
    >
      <div class="flex h-9 shrink-0 items-center border-b border-border px-3">
        <h2 class="min-w-0 flex-1 truncate text-xs font-semibold">{{ title }}</h2>
        <button
          type="button"
          class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          :aria-label="title"
          @click="emit('close')"
        >
          <X class="size-3" />
        </button>
      </div>
      <div class="p-4">
        <slot />
      </div>
    </div>
  </div>
</template>
