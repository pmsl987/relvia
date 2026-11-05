<script setup lang="ts">
/**
 * Bottom value panel: mirrors the focused cell's full content — long
 * TEXT/JSON values that truncate in the grid stay readable here. When
 * editing lands this becomes the editing surface (drop the readonly);
 * until then it is a viewer. Height is drag-resizable (top edge, same
 * protocol as the sidebar/column drags); collapse and height persist.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, ChevronUp } from 'lucide-vue-next'
import UiResizeHandle from '@/components/ui/UiResizeHandle.vue'

const props = defineProps<{
  /** The focused cell's projection, or null when nothing is focused. */
  cell: { column: string; type: string; value: unknown } | null
}>()

const { t } = useI18n()

const STORAGE_KEY = 'kingfisher.cellPreview'
const MIN_HEIGHT = 72
const MAX_HEIGHT = 400

interface Persisted {
  collapsed: boolean
  height: number
}

function loadPersisted(): Persisted {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '') as Partial<Persisted>
    return {
      collapsed: saved.collapsed === true,
      height:
        typeof saved.height === 'number'
          ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, saved.height))
          : 96,
    }
  } catch {
    return { collapsed: false, height: 96 }
  }
}

function persist(): void {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ collapsed: collapsed.value, height: height.value } satisfies Persisted),
  )
}

const initial = loadPersisted()
const collapsed = ref(initial.collapsed)
const height = ref(initial.height)

function toggle(): void {
  collapsed.value = !collapsed.value
  persist()
}

// Height drag (sidebar protocol): clamp every frame, persist once on
// release. Body cursor lock is the WebView2 workaround shared with the
// column-resize drag (see App.vue).
const panelEl = ref<HTMLElement | null>(null)
let dragBottom = 0

function beginResize(event: MouseEvent): void {
  event.preventDefault()
  dragBottom = panelEl.value?.getBoundingClientRect().bottom ?? 0
  document.body.dataset.cursorLock = '1'
  document.body.style.cursor = 'row-resize'
  document.addEventListener('mousemove', onResizeMove)
  document.addEventListener('mouseup', endResize)
}

function onResizeMove(event: MouseEvent): void {
  if (!dragBottom) return
  height.value = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, dragBottom - event.clientY))
}

function endResize(): void {
  dragBottom = 0
  delete document.body.dataset.cursorLock
  document.body.style.cursor = ''
  document.removeEventListener('mousemove', onResizeMove)
  document.removeEventListener('mouseup', endResize)
  persist()
}

onBeforeUnmount(endResize)

const isNull = computed(
  () =>
    props.cell !== null &&
    (props.cell.value === null || props.cell.value === undefined),
)

function display(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  return String(value)
}

// Bottom-panel tabs (shell): the value view is the first and only tab
// today; the strip is the container for later tabs.
// TODO(phase-4): DDL / row-detail tabs land here alongside the value tab.
const panelTabs = [{ key: 'value', label: 'workspace.valueTab' }]
</script>

<template>
  <!-- collapsed: slim reopen strip -->
  <div
    v-if="collapsed"
    class="flex h-7 shrink-0 cursor-pointer select-none items-center justify-center gap-1 border-t border-border text-3xs text-muted-foreground hover:text-foreground"
    :title="t('workspace.previewExpand')"
    @click="toggle"
  >
    <ChevronUp class="size-3" />
    {{ t('workspace.preview') }}
  </div>
  <div
    v-else
    ref="panelEl"
    class="flex shrink-0 flex-col bg-card"
    :style="{ height: height + 'px' }"
  >
    <!-- drag handle doubles as the panel's top border -->
    <UiResizeHandle direction="row" class="shrink-0" @mousedown="beginResize" />
    <div class="flex h-6 shrink-0 items-center gap-2 border-b border-border/60 px-2">
      <!-- tab strip: the container's growth point -->
      <button
        v-for="tab in panelTabs"
        :key="tab.key"
        class="rounded-sm px-1.5 text-3xs font-medium text-foreground"
        :class="tab.key === 'value' ? 'bg-accent' : 'text-muted-foreground hover:bg-accent/50'"
      >
        {{ t(tab.label) }}
      </button>
      <template v-if="cell">
        <span class="font-mono text-2xs font-semibold text-foreground">{{ cell.column }}</span>
        <span class="font-mono text-3xs text-muted-foreground">{{ cell.type }}</span>
      </template>
      <span v-else class="text-3xs text-muted-foreground">{{ t('workspace.previewHint') }}</span>
      <button
        class="ml-auto flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        :title="t('workspace.previewCollapse')"
        @click="toggle"
      >
        <ChevronDown class="size-3" />
      </button>
    </div>
    <textarea
      v-if="cell"
      readonly
      class="min-h-0 flex-1 resize-none bg-transparent px-2 py-1 font-mono text-2xs leading-5 text-foreground outline-none"
      :class="isNull ? 'text-muted-foreground/60 italic' : ''"
      :value="display(cell.value)"
      spellcheck="false"
    />
  </div>
</template>
