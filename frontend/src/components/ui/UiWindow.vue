<script setup lang="ts">
/**
 * Window-style modal shell (settings, heavy forms): a large panel with
 * a header bar and a close button. The backdrop only dims and never
 * dismisses — a window closes via the corner X or Escape. Focus is
 * trapped inside. The window geometry comes from the caller's class;
 * #header overrides the default title bar.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'

defineOptions({ inheritAttrs: false })

defineProps<{ title: string }>()
const emit = defineEmits<{ close: [] }>()

const layer = ref<HTMLElement | null>(null)

const FOCUSABLE = 'button, input, select, [tabindex]:not([tabindex="-1"])'

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const focusables = layer.value?.querySelectorAll<HTMLElement>(FOCUSABLE)
  if (!focusables || focusables.length === 0) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const current = document.activeElement
  const inside = current instanceof Node && layer.value?.contains(current)
  if (event.shiftKey && (!inside || current === first)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || current === last)) {
    event.preventDefault()
    first.focus()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-40 bg-foreground/10">
      <div
        ref="layer"
        v-bind="$attrs"
        class="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-3"
      >
        <slot name="header">
          <div class="flex h-9 shrink-0 items-center justify-between border-b border-border px-3">
            <span class="text-xs font-semibold">{{ title }}</span>
            <button
              type="button"
              class="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :aria-label="title"
              @click="emit('close')"
            >
              <X class="size-3" />
            </button>
          </div>
        </slot>
        <slot />
      </div>
    </div>
  </Teleport>
</template>
