<script setup lang="ts">
/**
 * The transient notice: slides in from the bottom-left, self-dismisses.
 * A toast announces — the durable record stays where it belongs (the
 * footer readout), so nothing that must survive goes in here. The
 * duration timer, the hover pause and the status-region semantics
 * come from Reka UI's Toast primitive; the slide-in is the named
 * toast-slide-in animation. Attention pulses twice, success appears
 * once and leaves. Mounted-when-open contract: the parent v-if's the
 * toast and unmounts it on `close`. The read-screen labels come from
 * the locales (Reka's defaults are English): the viewport's
 * aria-label and the announce prefix — a zh toast announces
 * 「通知 <message>」.
 */
import { Check, TriangleAlert, X } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import {
  ToastClose,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastRoot,
  ToastViewport,
} from 'reka-ui'

const { t } = useI18n()

withDefaults(
  defineProps<{ message: string; duration?: number; tone?: 'attention' | 'success' }>(),
  {
    duration: 5000,
    tone: 'attention',
  },
)
const emit = defineEmits<{ close: [] }>()

function onOpenChange(open: boolean): void {
  if (!open) emit('close')
}
</script>

<template>
  <ToastProvider :label="t('toast.announcePrefix')">
    <ToastPortal>
      <!-- the toast tier sits above the modal scrim (z-50): a notice
           stays readable and its close stays clickable while a dialog
           is open -->
      <ToastViewport :label="t('toast.viewportLabel')" class="fixed bottom-3 left-3 z-60">
        <ToastRoot
          :open="true"
          :duration="duration"
          class="toast-slide-in flex max-w-md items-start gap-1.5 rounded border bg-card px-3 py-2 text-xs shadow-2"
          :class="[
            tone === 'success'
              ? 'border-success/40 text-success-text'
              : 'toast-attention border-error/40 text-error-text',
          ]"
          @update:open="onOpenChange"
        >
          <Check v-if="tone === 'success'" class="mt-px size-3 shrink-0" />
          <TriangleAlert v-else class="mt-px size-3 shrink-0" />
          <ToastDescription class="min-w-0 flex-1 select-text">{{ message }}</ToastDescription>
          <ToastClose class="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground">
            <X class="size-3" />
          </ToastClose>
        </ToastRoot>
      </ToastViewport>
    </ToastPortal>
  </ToastProvider>
</template>
