<script setup lang="ts">
/**
 * The structure page's plan band: the staged DDL as one selectable
 * document (horizontal, resizable from its top edge), the plan error
 * in the reader's place, copy-all on the title row. Content comes
 * from the props; the owning page feeds its session state.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Copy } from 'lucide-vue-next'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'
import SqlTextView from '@/components/sql/SqlTextView.vue'

const props = defineProps<{ sql: string; planning: boolean; error: string }>()

const { t } = useI18n()

const band = ref<HTMLElement | null>(null)
const height = ref(96)
let drag: { startY: number; startHeight: number } | null = null

/** The opening height: a third of the card, clamped into the drag's
 *  own range — measured once at mount; a later window resize keeps
 *  the user's drag as the height's authority. */
function initHeight(): void {
  const card = band.value?.parentElement
  if (!card) return
  const max = Math.max(96, card.clientHeight - 208)
  height.value = Math.max(48, Math.min(max, Math.floor(card.clientHeight / 3)))
}

function onResizeStart(event: MouseEvent): void {
  drag = { startY: event.clientY, startHeight: height.value }
}

function onResizeMove(event: MouseEvent): void {
  if (!drag || !band.value) return
  // The ceiling is the card itself: leave the toolbar, the section
  // strip, and a working minimum of the grid above; beyond that the
  // band takes whatever the card has.
  const card = band.value.parentElement
  const max = card ? Math.max(96, card.clientHeight - 208) : 320
  height.value = Math.max(48, Math.min(max, drag.startHeight + drag.startY - event.clientY))
}

function onResizeEnd(): void {
  drag = null
}

onMounted(() => {
  initHeight()
  window.addEventListener('mousemove', onResizeMove)
  window.addEventListener('mouseup', onResizeEnd)
})
onBeforeUnmount(() => {
  window.removeEventListener('mousemove', onResizeMove)
  window.removeEventListener('mouseup', onResizeEnd)
})

function copyPreview(): void {
  void navigator.clipboard?.writeText(props.sql)
}
</script>

<template>
  <div ref="band" class="flex shrink-0 flex-col bg-muted/40">
    <UiResizeHandle
      direction="row"
      class="shrink-0"
      @mousedown.prevent="onResizeStart"
    />
    <div class="flex min-h-0 flex-col overflow-hidden" :style="{ height: height + 'px' }">
      <div class="flex h-6 shrink-0 items-center gap-1 border-b border-border/60 px-2">
        <span class="text-2xs font-medium text-muted-foreground">
          {{ t('structure.shared.sqlPreview') }}
          <span v-if="planning"> · {{ t('structure.updating') }}</span>
        </span>
        <UiIconButton
          :icon="Copy"
          :title="t('cellMenu.copy')"
          :disabled="sql === ''"
          @click="copyPreview"
        />
      </div>
      <p
        v-if="error"
        class="mx-3 mb-2 min-h-0 flex-1 overflow-auto break-all font-mono text-2xs leading-relaxed text-error-text"
      >
        {{ error }}
      </p>
      <div v-else class="mx-3 mb-2 min-h-0 flex-1 overflow-hidden rounded border border-border bg-card">
        <SqlTextView :text="sql" size-class="h-full text-2xs text-foreground" />
      </div>
    </div>
  </div>
</template>
