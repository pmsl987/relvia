<script setup lang="ts">
/**
 * Status footer of a table tab: executed-SQL readout (click to copy)
 * and the loading progress — rows accumulate as the user scrolls, so
 * the readout is loaded-of-total, not page numbers. Pure projection of
 * the query result — the host owns loading and re-runs.
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download, Loader2, RotateCw } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { showPlannedNotice } from '@/lib/plannedNotice'
import type { QueryResult } from './tableQuery'

const props = defineProps<{
  result: QueryResult
  loading: boolean
  /** The next page is arriving (scrolling continues meanwhile). */
  appending: boolean
}>()

const emit = defineEmits<{ refresh: [] }>()

const { t } = useI18n()

// TODO(phase-4): wire the four export paths (SPEC-export.md) — CSV/JSON
// × loaded rows (client-side) / all rows (backend streaming); the menu
// is a shell for now.
const exportMenu = ref<{ x: number; y: number } | null>(null)

function onExportClick(event: MouseEvent): void {
  // Anchor above the button; the four-item list is ~110px tall.
  exportMenu.value =
    exportMenu.value ? null : { x: event.clientX - 160, y: event.clientY - 118 }
}

function copySql(): void {
  const sql = props.result.sql
  if (!sql) return
  navigator.clipboard?.writeText(sql).catch(() => legacyCopy(sql))
}

/** execCommand fallback for webviews without the async clipboard API. */
function legacyCopy(text: string): void {
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}
</script>

<template>
  <div
    class="flex h-7 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-3xs text-muted-foreground"
  >
    <span
      v-if="result.sql"
      class="min-w-0 flex-1 cursor-pointer truncate font-mono text-muted-foreground"
      :title="result.sql"
      @click="copySql"
    >
      {{ result.sql }}
    </span>
    <div class="flex shrink-0 items-center gap-3">
      <span class="shrink-0">
        {{ t('workspace.loaded', { count: result.rows.length.toLocaleString() }) }}
        <template v-if="result.total !== undefined">
          · {{ t('workspace.total', { count: result.total.toLocaleString() }) }}
        </template>
        · {{ result.elapsed_ms }}ms
      </span>
      <span v-if="appending" class="flex shrink-0 items-center gap-1">
        <Loader2 class="size-3 animate-spin" />
        {{ t('workspace.loadingMore') }}
      </span>
      <div class="shrink-0">
        <UiButton variant="ghost" size="sm" :title="t('exportMenu.title')" @click="onExportClick">
          <Download class="size-3" />
        </UiButton>
        <UiPopoverMenu
          :open="!!exportMenu"
          :x="exportMenu?.x ?? 0"
          :y="exportMenu?.y ?? 0"
          @close="exportMenu = null"
        >
          <UiPopoverItem v-for="key in ['csvLoaded', 'csvAll', 'jsonLoaded', 'jsonAll']" :key="key" @click="showPlannedNotice(); exportMenu = null">
            {{ t(`exportMenu.${key}`) }}
          </UiPopoverItem>
        </UiPopoverMenu>
      </div>
      <UiButton variant="ghost" size="sm" :title="t('workspace.refresh')" @click="emit('refresh')">
        <RotateCw class="size-3" :class="loading ? 'animate-spin' : ''" />
      </UiButton>
    </div>
  </div>
</template>
