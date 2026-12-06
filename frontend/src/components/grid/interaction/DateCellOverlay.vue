<script setup lang="ts">
/**
 * The date cell-panel: a dumb month calendar positioned under the
 * editing cell by its host (which teleports it out of the clipped
 * grid cell and supplies the coordinates). The host owns focus
 * discipline — every calendar press is mousedown.prevent, so the edit
 * input never blurs and the session survives the whole visit; the
 * calendar itself never takes the keyboard (arrows stay with the
 * input). The datetime time row is the one deliberate exception: it
 * is an input, it takes focus and keys, and the host's blur
 * tolerance keeps the session alive across the visit.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { monthMatrix } from './calendarGrid'
import { parseDateInput } from '@/lib/dateInput'

const props = withDefaults(
  defineProps<{
    /** The draft's parsed date (YYYY-MM-DD) — the highlighted day. */
    selected: string | null
    /** The month the panel opens on (the draft's, else today's). */
    initialYear: number
    initialMonth: number
    /** Today as YYYY-MM-DD — the bold mark and the Today row's pick. */
    today: string
    /** Show the time-of-day row (datetime columns only; a time
     *  column gets no panel at all). */
    withTime?: boolean
    /** The time part the panel opens on (HH:MM:SS[.frac] or '') —
     *  the row's mount-time anchor and Escape revert, never re-synced
     *  from the draft afterwards. */
    initialTime?: string
  }>(),
  { withTime: false, initialTime: '' },
)
const emit = defineEmits<{
  pick: [dateText: string]
  /** The row's current text — the host merges it while it parses. */
  timeInput: [timeText: string]
  /** Enter/Tab in the row: the host returns focus to the cell input. */
  timeDone: []
  /** Focus left the row — the host decides whether the session ends. */
  timeFocusout: [event: FocusEvent]
}>()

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

// The calendar presses never steal focus; the time row's press must
// go through, or its input could never be reached.
function guardMousedown(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('[data-time-row]')) return
  event.preventDefault()
}

const rowText = ref(props.initialTime)
// The same parser the host merges with — one truth for the red ring
// and the merge, and rejecting never depends on the clock.
const rowInvalid = computed(
  () => rowText.value.trim() !== '' && parseDateInput(rowText.value, 'time', new Date()) === null,
)

/** Escape reverts the row to the opened time and re-merges it, so a
 *  newly picked date survives while the clock text resets. */
function revertRow(): void {
  rowText.value = props.initialTime
  emit('timeInput', props.initialTime)
}
</script>

<template>
  <div
    class="absolute z-40 w-max rounded-md border border-border bg-popover/90 p-1 shadow-2 backdrop-blur-md"
    @mousedown="guardMousedown"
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
    <!-- The time row: an eager alternate surface for the draft's time
         part — every keystroke emits, the host merges while it parses.
         Not in the tab chain (tabindex -1): Tab from the cell input
         must step the grid, not enter the panel; the row is reached by
         click and leaves by Enter/Tab (back to the cell input). -->
    <div v-if="withTime" data-time-row class="mt-1 border-t border-border pt-1">
      <input
        v-model="rowText"
        type="text"
        tabindex="-1"
        placeholder="HH:MM:SS"
        class="w-28 rounded border bg-transparent px-1.5 py-1 text-center font-mono text-3xs text-foreground outline-none"
        :class="rowInvalid ? 'border-error' : 'border-border'"
        @input="emit('timeInput', rowText)"
        @keydown.enter.prevent="emit('timeDone')"
        @keydown.tab.prevent="emit('timeDone')"
        @keydown.escape.prevent="revertRow"
        @focusout="emit('timeFocusout', $event)"
      />
    </div>
  </div>
</template>
