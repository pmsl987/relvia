<script setup lang="ts">
/**
 * The date cell-panel: a dumb month calendar positioned under the
 * editing cell by its host (which teleports it out of the clipped
 * grid cell and supplies the coordinates). The host owns focus
 * discipline — every press is mousedown.prevent, so the edit input
 * never blurs and the session survives the whole visit; the panel
 * itself never takes the keyboard (arrows stay with the input).
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { monthMatrix } from './calendarGrid'

const props = defineProps<{
  /** The draft's parsed date (YYYY-MM-DD) — the highlighted day. */
  selected: string | null
  /** The month the panel opens on (the draft's, else today's). */
  initialYear: number
  initialMonth: number
  /** Today as YYYY-MM-DD — the bold mark and the Today row's pick. */
  today: string
}>()
const emit = defineEmits<{ pick: [dateText: string] }>()

const { locale, t } = useI18n()

const view = ref({ year: props.initialYear, month: props.initialMonth })

function nav(delta: number): void {
  const next = new Date(view.value.year, view.value.month - 1 + delta, 1)
  view.value = { year: next.getFullYear(), month: next.getMonth() + 1 }
}

const weeks = computed(() => monthMatrix(view.value.year, view.value.month))
const header = computed(
  () => `${view.value.year}-${String(view.value.month).padStart(2, '0')}`,
)

// Monday-first labels — the header stays numeric, so these are the
// panel's only locale-conditional glyphs.
const weekdayLabels = computed(() =>
  locale.value === 'zh'
    ? ['一', '二', '三', '四', '五', '六', '日']
    : ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'],
)

function dayText(day: number): string {
  return `${header.value}-${String(day).padStart(2, '0')}`
}

function pick(day: number): void {
  emit('pick', dayText(day))
}
</script>

<template>
  <div
    class="absolute z-40 w-max rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
    @mousedown.prevent
  >
    <div class="flex items-center p-1">
      <button
        type="button"
        class="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('datePanel.prevMonth')"
        @click="nav(-1)"
      >
        <ChevronLeft class="size-2.5" />
      </button>
      <span class="min-w-16 text-center font-mono text-3xs text-foreground">
        {{ header }}
      </span>
      <button
        type="button"
        class="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('datePanel.nextMonth')"
        @click="nav(1)"
      >
        <ChevronRight class="size-2.5" />
      </button>
    </div>
    <div class="grid grid-cols-7 gap-0.5">
      <span
        v-for="label in weekdayLabels"
        :key="label"
        class="flex h-6 w-6 items-center justify-center text-3xs text-muted-foreground"
      >
        {{ label }}
      </span>
      <template v-for="(week, weekIndex) in weeks" :key="weekIndex">
        <template v-for="(cell, dayIndex) in week" :key="dayIndex">
          <button
            v-if="cell.inMonth"
            type="button"
            class="flex h-6 w-6 cursor-pointer items-center justify-center rounded font-mono text-3xs text-foreground hover:bg-foreground/5"
            :class="[
              selected === dayText(cell.day) ? 'bg-accent' : '',
              today === dayText(cell.day) ? 'font-semibold' : '',
            ]"
            @click="pick(cell.day)"
          >
            {{ cell.day }}
          </button>
          <span v-else class="h-6 w-6"></span>
        </template>
      </template>
    </div>
    <div class="mt-1 border-t border-border pt-1">
      <button
        type="button"
        class="flex w-full cursor-pointer items-center justify-center rounded px-1.5 py-1 text-3xs text-foreground hover:bg-foreground/5"
        @click="emit('pick', today)"
      >
        {{ t('datePanel.today') }}
      </button>
    </div>
  </div>
</template>
