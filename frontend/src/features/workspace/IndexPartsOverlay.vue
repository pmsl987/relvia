<script setup lang="ts">
/**
 * The index key-parts popover: a structured view over the parts cell's
 * free text (the one source). Opened from the cell menu; every row
 * edit recomposes the text and reports it — the host stages it into
 * the draft and the plan follows. A functional part shows as a
 * read-only expression row (the text path keeps its editing).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GripVertical, Plus, Trash2 } from 'lucide-vue-next'
import { composeIndexPartsText, parseIndexParts } from '@/lib/parseIndexParts'
import { overlayPosition } from '@/components/grid/overlayAnchor'
import ComboCellOverlay from '@/components/grid/interaction/ComboCellOverlay.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import type { StructureIndexPartInput } from '@/api/structure'

const { t } = useI18n()

const DIRECTION_OPTIONS = [
  { value: 'asc', label: 'asc' },
  { value: 'desc', label: 'desc' },
]

const props = defineProps<{
  /** The parts text the popover opens over (parsed into rows). */
  text: string
  /** The column-name vocabulary for the per-row word list. */
  columns: readonly string[]
  /** The anchoring cell's box: the popover aligns to it (left edge,
   *  width) and lands below, flipped above near the window's bottom
   *  edge — the combobox list's anchoring mind. */
  anchor: { left: number; top: number; right: number; bottom: number }
}>()

const emit = defineEmits<{ compose: [text: string]; close: [] }>()

interface PartRow {
  id: number
  column: string
  /** null = whole column. */
  prefix: number | null
  desc: boolean
  /** A functional part, read-only in the popover (verbatim). */
  expression: string
}

const PART_ROW_HEIGHT = 30

/** The field column's floor in ch: the longest vocabulary word (the
 *  word list fits the shell without truncation) plus input padding. */
const fieldMinCh = Math.max(12, ...props.columns.map((column) => column.length)) + 2

const rows = ref<PartRow[]>([])
const popoverEl = ref<HTMLElement | null>(null)
const position = ref({ left: 0, top: 0 })
const popoverMinWidth = ref(0)
const popoverMaxWidth = ref(0)
const placed = ref(false)
let nextId = 1

function rowOf(part: StructureIndexPartInput): PartRow {
  return {
    id: nextId++,
    column: part.column ?? '',
    prefix: part.prefix && part.prefix > 0 ? part.prefix : null,
    desc: part.desc ?? false,
    expression: part.expression ?? '',
  }
}

// An unparsable text starts the popover from one blank row (the
// structured view is the improve-anyway path).
const parsed = (parseIndexParts(props.text) ?? []).map(rowOf)
rows.value = parsed.length > 0 ? parsed : [blankRow()]

// The recomposition runs on every row mutation — the popover has no
// confirm step; the text and the plan just follow.
watch(rows, () => {
  emit('compose', composeIndexPartsText(
    rows.value.map((row) => ({
      column: row.column, prefix: row.prefix ?? 0, desc: row.desc,
      expression: row.expression,
    })),
  ))
}, { deep: true })

// Anchored once on mount: the shell width follows its content (the
// word list fits without truncation) with the anchor cell's width as
// the floor; position waits one patch so the measured box drives the
// flip and the horizontal clamp. The popover does not follow a moving
// cell (a scroll under it closes it — the outside-press guard below).
onMounted(() => {
  const frame = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
  popoverMinWidth.value = Math.max(props.anchor.right - props.anchor.left, 280)
  popoverMaxWidth.value = Math.max(0, frame.right - props.anchor.left - 8)
  void nextTick(() => {
    const box = popoverEl.value?.getBoundingClientRect()
    if (box === undefined) return
    position.value = overlayPosition(props.anchor, frame, { width: box.width, height: box.height })
    placed.value = true
  })
  window.addEventListener('pointerdown', onWindowPointerDown, true)
  window.addEventListener('keydown', onWindowKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onWindowPointerDown, true)
  window.removeEventListener('keydown', onWindowKeydown)
})

function onWindowPointerDown(event: PointerEvent): void {
  const target = event.target as Node
  if (popoverEl.value?.contains(target)) {
    // inside the shell: a press off the open combobox retires the
    // word list; a press outside the shell retires the popover
    const wrap = openListFor.value !== null ? wordWrapEls.get(openListFor.value) : undefined
    if (wrap === undefined || !wrap.contains(target)) openListFor.value = null
    return
  }
  emit('close')
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (openListFor.value !== null) {
    openListFor.value = null // the word list closes first
    return
  }
  emit('close')
}

// --- the per-row column word list (locate-not-filter) ------------------

const openListFor = ref<number | null>(null)
const query = ref('')

/** The open word list's field wrapper (the input and the list
 *  itself): the only inside-press surface that keeps it open. */
const wordWrapEls = new Map<number, HTMLElement>()

function setWordWrapEl(id: number, el: unknown): void {
  if (el === null) wordWrapEls.delete(id)
  else wordWrapEls.set(id, el as HTMLElement)
}

/** The first vocabulary word the typed text prefixes; the list itself
 *  stays full (locate, not filter). */
const locatedIndex = computed(() => {
  const lowered = query.value.toLowerCase()
  return props.columns.findIndex((word) => word.toLowerCase().startsWith(lowered))
})

function focusList(row: PartRow): void {
  openListFor.value = row.id
  query.value = row.column
}

function toggleList(row: PartRow, event: MouseEvent): void {
  if (openListFor.value !== row.id) return // closed: the focus that follows opens it
  if (document.activeElement !== event.target) return // refocusing: let focus re-open
  event.preventDefault()
  openListFor.value = null
}

function pick(row: PartRow, word: string): void {
  row.column = word
  query.value = word
  openListFor.value = null
}

function onWordInputKeydown(event: KeyboardEvent, row: PartRow): void {
  if (event.key !== 'Enter') return
  event.preventDefault()
  const word = props.columns[locatedIndex.value]
  if (word !== undefined) pick(row, word)
}

function onPrefixInput(row: PartRow, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  row.prefix = Number.isFinite(value) && value > 0 ? value : null
}

// --- the live reorder (the row itself is the ghost) --------------------

const dragId = ref<number | null>(null)

const rowEls = new Map<number, HTMLElement>()

function setRowEl(id: number, el: unknown): void {
  if (el === null) rowEls.delete(id)
  else rowEls.set(id, el as HTMLElement)
}

/** The row's layout top, transform compensated (a glide in flight
 *  reports the transformed box). */
function layoutTop(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform
  const offset = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
  return el.getBoundingClientRect().top - offset
}

// A splice displaces rows; each displaced row plays the delta back
// (FLIP), so an exchange reads as motion instead of a jump cut.
function glide(before: Map<number, number>): void {
  void nextTick(() => {
    for (const row of rows.value) {
      const el = rowEls.get(row.id)
      const was = before.get(row.id)
      if (el === undefined || was === undefined) continue
      const delta = was - layoutTop(el)
      if (delta === 0) continue
      el.style.transition = 'none'
      el.style.transform = `translateY(${delta}px)`
      el.getBoundingClientRect() // reflow so the transition plays
      el.style.transition = 'transform 150ms ease-out'
      el.style.transform = ''
    }
  })
}

function onGripPointerDown(event: PointerEvent, id: number): void {
  if (event.button !== 0) return
  const startY = event.clientY
  // The drop index rides the pointer's travel from the grab position —
  // re-reading the row's current index would chase its own swaps.
  const startIndex = rows.value.findIndex((row) => row.id === id)
  let travelled = false
  const move = (moveEvent: PointerEvent): void => {
    if (!travelled && Math.abs(moveEvent.clientY - startY) < 4) return
    travelled = true
    dragId.value = id
    const index = rows.value.findIndex((row) => row.id === id)
    const target = Math.max(
      0,
      Math.min(rows.value.length - 1, Math.round((moveEvent.clientY - startY) / PART_ROW_HEIGHT) + startIndex),
    )
    if (target !== index) {
      const before = new Map<number, number>()
      for (const row of rows.value) {
        const el = rowEls.get(row.id)
        if (el !== undefined) before.set(row.id, layoutTop(el))
      }
      const [moved] = rows.value.splice(index, 1)
      rows.value.splice(target, 0, moved)
      glide(before)
    }
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    dragId.value = null
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

// --- row verbs ---------------------------------------------------------

function blankRow(): PartRow {
  return { id: nextId++, column: '', prefix: null, desc: false, expression: '' }
}

function addRow(): void {
  rows.value.push(blankRow())
}

function removeRow(id: number): void {
  rows.value = rows.value.filter((row) => row.id !== id)
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="popoverEl"
      class="fixed z-50 w-max rounded-md border border-border bg-popover/95 shadow-2 backdrop-blur-md"
      :style="{ left: position.left + 'px', top: position.top + 'px', 'min-width': popoverMinWidth + 'px', 'max-width': popoverMaxWidth + 'px', visibility: placed ? 'visible' : 'hidden' }"
    >
      <div class="flex flex-col p-1">
        <div
          v-for="row in rows"
          :key="row.id"
          :ref="(el) => setRowEl(row.id, el)"
          class="group flex items-center gap-1 rounded px-0.5"
          :class="dragId === row.id ? 'bg-accent' : ''"
          :style="{ height: PART_ROW_HEIGHT + 'px' }"
        >
          <!-- the gutter seat: the index strip's delete verb (Trash2,
               full-cell, the same icon vocabulary) -->
          <div class="flex h-full w-6 shrink-0 items-center justify-center">
            <button
              class="flex h-full w-full items-center justify-center text-muted-foreground/60 hover:bg-foreground/5 hover:text-foreground"
              :title="t('structure.indexes.removePart')"
              @click="removeRow(row.id)"
            >
              <Trash2 class="size-2.5" />
            </button>
          </div>
          <span
            v-if="row.expression"
            class="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-foreground"
            :title="row.expression"
          >
            ({{ row.expression }})
          </span>
          <template v-else>
            <div class="relative flex-1" :ref="(el) => setWordWrapEl(row.id, el)" :style="{ 'min-width': fieldMinCh + 'ch' }">
              <input
                v-model="row.column"
                class="h-6 w-full rounded border border-border bg-card px-1.5 font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
                :placeholder="t('structure.indexes.columnPlaceholder')"
                @focus="focusList(row)"
                @input="focusList(row)"
                @keydown="onWordInputKeydown($event, row)"
                @mousedown="toggleList(row, $event)"
              />
              <ComboCellOverlay
                v-if="openListFor === row.id && columns.length > 0"
                class="!absolute top-full left-0 mt-0.5 !w-full"
                :options="columns"
                :highlighted="locatedIndex"
                @pick="(word) => pick(row, word)"
              />
            </div>
            <input
              :value="row.prefix ?? ''"
              class="h-6 w-12 rounded border border-border bg-card px-1 text-center font-mono text-2xs text-foreground outline-none placeholder:text-3xs placeholder:text-muted-foreground/60"
              :placeholder="row.prefix !== null ? '' : t('structure.indexes.wholeColumn')"
              :title="t('structure.indexes.prefixTitle')"
              @input="onPrefixInput(row, $event)"
            />
          </template>
          <UiSelect
            class="w-16 shrink-0"
            :model-value="row.desc ? 'desc' : 'asc'"
            :options="DIRECTION_OPTIONS"
            variant="ghost"
            size="2xs"
            @update:model-value="row.desc = $event === 'desc'"
          />
          <span
            class="cursor-grab text-muted-foreground/40 group-hover:text-muted-foreground active:cursor-grabbing"
            :title="t('structure.indexes.reorder')"
            @pointerdown.prevent="onGripPointerDown($event, row.id)"
          >
            <GripVertical class="size-3" />
          </span>
        </div>
        <!-- the tail seat: the strip's tail Plus at the gutter column -->
        <div class="flex items-center px-0.5" :style="{ height: PART_ROW_HEIGHT + 'px' }">
          <div class="flex w-6 shrink-0 items-center justify-center">
            <button
              class="rounded p-0.5 text-muted-foreground/70 hover:bg-foreground/5 hover:text-foreground"
              :title="t('structure.indexes.addPart')"
              @click="addRow"
            >
              <Plus class="size-2.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
