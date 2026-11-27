<script setup lang="ts" generic="Id extends number | string">
/**
 * The draft grid's left-edge row-verb strip: one verb per row (the
 * button stages the delete, the restore icon shows where the host
 * has an undo), the add verb riding the tail. The outer box clips
 * below the grid's header; the inner column mirrors the viewport's
 * vertical scroll; pointer events pass through except on buttons.
 */
import { ref, watch } from 'vue'
import { Plus, Trash2, Undo2 } from 'lucide-vue-next'
import { ROW_HEIGHT } from '@/components/data/columnSizing'

const props = defineProps<{
  rows: Array<{ id: Id; deleted: boolean }>
  /** The grid's scrolling viewport — the strip translates with it. */
  viewport: HTMLElement | null
  /** The clip window's top inset (the host's own layout context). */
  topOffset: string
  /** The restore branch; absent planes delete outright. */
  canRestore?: boolean
  disabled?: boolean
  removeTitle: string
  restoreTitle?: string
  addTitle?: string
}>()

const emit = defineEmits<{
  /** The row's verb: (id, restore) — restore is false on planes
   *  without one, and always false for a live row. */
  toggle: [id: Id, restore: boolean]
  add: []
}>()

const rowScrollTop = ref(0)

watch(
  () => props.viewport,
  (el, _, onCleanup) => {
    if (!el) return
    const sync = (): void => {
      rowScrollTop.value = el.scrollTop
    }
    sync() // the viewport may already be scrolled at attach
    el.addEventListener('scroll', sync, { passive: true })
    onCleanup(() => el.removeEventListener('scroll', sync))
  },
  { immediate: true },
)
</script>

<template>
  <div
    class="pointer-events-none absolute bottom-0 left-0 top-0 z-30 w-6 overflow-hidden border-r border-border"
    :style="{ marginTop: topOffset }"
  >
    <div class="flex flex-col bg-card" :style="{ transform: `translateY(${-rowScrollTop}px)` }">
      <div
        v-for="row in rows"
        :key="row.id"
        class="flex items-center justify-center"
        :style="{ height: ROW_HEIGHT + 'px' }"
      >
        <button
          class="pointer-events-auto flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
          :class="row.deleted ? 'text-warning-text/70' : ''"
          :disabled="disabled"
          :title="row.deleted && canRestore ? restoreTitle : removeTitle"
          @click="emit('toggle', row.id, row.deleted && canRestore === true)"
        >
          <Undo2 v-if="row.deleted && canRestore" class="size-2.5" />
          <Trash2 v-else class="size-2.5" />
        </button>
      </div>
      <div
        v-if="addTitle !== undefined"
        class="flex items-center justify-center"
        :style="{ height: ROW_HEIGHT + 'px' }"
      >
        <button
          class="pointer-events-auto rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
          :disabled="disabled"
          :title="addTitle"
          @click="emit('add')"
        >
          <Plus class="size-2.5" />
        </button>
      </div>
    </div>
  </div>
</template>
