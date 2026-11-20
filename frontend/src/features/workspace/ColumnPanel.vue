<script setup lang="ts">
/**
 * The header's vertical twin: every column of the result set as a
 * manageable row. The header stays the reading surface hugging the
 * data; this panel is the management surface — same verbs, same
 * single state, different projection. Click a row to jump to its
 * column (a hidden one reappears on the way); the eye toggles
 * visibility in place; the inline button cycles the sort; rows
 * drag to reorder the grid's columns themselves (the user's
 * arranged order — the reset button, shown only while one exists,
 * returns the table's own); beside the search, the set-level
 * buttons — hide/show everything, and the grid-wide type/comment
 * header lines (global view preferences, the settings store's own
 * state). Rides the table's left edge at its full height, so
 * changes are seen live; search narrows wide tables.
 */
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Braces,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  MessageSquare,
  Pin,
  PinOff,
  RotateCcw,
  Search,
} from 'lucide-vue-next'
import type { ColumnMeta } from '@/api/metadata'
import UiInput from '@/components/ui/UiInput.vue'
import UiEditMenu from '@/components/ui/UiEditMenu.vue'
import { useSettingsStore } from '@/stores/settings'
import { applyOrder } from '@/components/data/columnSizing'
import { usePanelRowDrag } from './usePanelRowDrag'

const props = defineProps<{
  /** Every column of the result set, in table order. */
  columns: ColumnMeta[]
  /** Hidden column names (visibility state stays with the tab). */
  hiddenColumns: string[]
  /** Pinned column names — the frozen pane's membership, mirrored here
   *  as the pin buttons' state. */
  pinnedColumns?: string[]
  /** The user's arranged column order (names), null for table order;
   *  reorders the rows here and the grid's columns on the host side. */
  columnOrder?: string[] | null
  /** Relation-endpoint column names of this table (link badge). */
  relationColumns: string[]
  /** The standing sort (single column), shared with the header. */
  sort: { column: string; dir: 'asc' | 'desc' } | null
}>()
const emit = defineEmits<{
  locate: [name: string]
  sort: [name: string]
  /** Toggle one column's visibility in place (hiding rides the tab's
   *  staged-edit guard on the host side). */
  toggle: [name: string]
  /** Pin one column into the frozen pane, or pull it back out — the
   *  grid's most discoverable freeze entry, one click. */
  pin: [name: string]
  /** A dragged row landed: move `name` to just before `before` (the
   *  end of the list when null) in the user's column order. */
  reorder: [name: string, before: string | null]
  /** Drop the user's arrangement — the table's own order returns. */
  resetOrder: []
  /** Flip the whole set: hide everything while anything is visible,
   *  show everything once all is hidden (staged-edit columns stay
   *  visible, host side). */
  toggleAll: []
  /** Right-click opens the header's column menu on this column —
   *  same menu, same verbs, third entry point. */
  menu: [payload: { x: number; y: number; name: string }]
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const search = ref('')
const matches = computed(() => {
  const ordered = applyOrder(props.columns, props.columnOrder ?? null)
  const needle = search.value.trim().toLowerCase()
  if (!needle) return ordered
  return ordered.filter((column) => column.name.toLowerCase().includes(needle))
})
const hiddenSet = computed(() => new Set(props.hiddenColumns))
const pinnedSet = computed(() => new Set(props.pinnedColumns ?? []))
const relationSet = computed(() => new Set(props.relationColumns))
const allHidden = computed(
  () => props.columns.length > 0 && props.hiddenColumns.length >= props.columns.length,
)

/** The width is the list's own max-content (the longest column name
 *  and its row furniture, measured by the layout engine), capped so
 *  mega-names truncate instead of eating the grid. */
const panelWidth = 'min(max-content, 20rem)'

/** The row's sort icon state: the active column shows its direction,
 *  others offer the cycle on hover (none → asc → desc → none, the
 *  header's own three states). */
function sortStateOf(name: string): 'asc' | 'desc' | null {
  return props.sort?.column === name ? props.sort.dir : null
}

// Row drag: the composable owns the pointer mechanics, the rows stay
// in place (dimmed) while a ghost follows and a line marks the slot.
const listEl = useTemplateRef<HTMLElement>('listEl')
const { draggingName, insertBeforeIndex, ghostX, ghostY, onRowPointerDown } =
  usePanelRowDrag(listEl, (name, beforeIndex) => {
    const before =
      beforeIndex != null ? (matches.value[beforeIndex]?.name ?? null) : null
    if (before !== name) emit('reorder', name, before)
  })
const ghostColumn = computed(() =>
  props.columns.find((column) => column.name === draggingName.value),
)

// The system edit menu on the search input, same as every other field.
const searchField = useTemplateRef<InstanceType<typeof UiInput>>('searchField')
const editMenu = ref<{ x: number; y: number } | null>(null)
</script>

<template>
  <div
    class="flex min-w-40 shrink-0 flex-col border-r border-border bg-popover/40"
    :style="{ width: panelWidth }"
  >
    <div class="mx-1.5 mt-1.5 mb-1 flex items-center gap-1.5">
      <div class="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-border bg-card px-1.5 py-1">
        <Search class="size-2.5 shrink-0 text-muted-foreground/60" />
        <UiInput
          ref="searchField"
          v-model="search"
          bare
          class="w-full"
          spellcheck="false"
          :placeholder="t('toolbar.searchColumns')"
          @contextmenu.prevent.stop="editMenu = { x: $event.clientX, y: $event.clientY }"
        />
      </div>
      <!-- set-level verbs beside the search: one button, both ways —
           it hides everything while anything is visible, shows
           everything once all is hidden -->
      <button
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="allHidden ? t('toolbar.showAll') : t('toolbar.hideAll')"
        @click="emit('toggleAll')"
      >
        <EyeOff v-if="!allHidden" class="size-3" />
        <Eye v-else class="size-3" />
      </button>
      <!-- grid-wide header lines: view preferences, not column verbs —
           the settings store is their single state source -->
      <button
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
        :class="settings.headerTypes ? 'text-foreground' : 'text-muted-foreground/40'"
        :title="t('headerMenu.showTypes')"
        @click="settings.setHeaderTypes(!settings.headerTypes)"
      >
        <Braces class="size-3" />
      </button>
      <button
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
        :class="settings.headerComments ? 'text-foreground' : 'text-muted-foreground/40'"
        :title="t('headerMenu.showComments')"
        @click="settings.setHeaderComments(!settings.headerComments)"
      >
        <MessageSquare class="size-3" />
      </button>
      <!-- the arrangement's way back: appears only once the user has
           dragged one, returns the table's own order -->
      <button
        v-if="columnOrder != null"
        type="button"
        class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        :title="t('toolbar.resetOrder')"
        @click="emit('resetOrder')"
      >
        <RotateCcw class="size-3" />
      </button>
    </div>

    <div ref="listEl" class="min-h-0 flex-1 overflow-y-auto p-1">
      <template v-for="(column, index) in matches" :key="column.name">
        <!-- the drop slot's line: the first row the pointer's center
             crossing names -->
        <div
          v-if="draggingName && insertBeforeIndex === index"
          class="mx-1 my-0.5 h-0.5 rounded-full bg-primary"
        />
        <button
          :data-col-name="column.name"
          class="group flex w-full cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1.5 text-left hover:bg-foreground/5"
          :class="draggingName === column.name ? 'opacity-40' : ''"
          @pointerdown="onRowPointerDown($event, column.name)"
          @click="emit('locate', column.name)"
          @contextmenu.prevent.stop="
            hiddenSet.has(column.name) || emit('menu', { x: $event.clientX, y: $event.clientY, name: column.name })
          "
        >
          <!-- the eye toggles visibility in place; the row click keeps
               its jump meaning, so the toggle stops propagation -->
          <button
            type="button"
            data-row-action
            class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
            :title="hiddenSet.has(column.name) ? t('toolbar.showColumn') : t('headerMenu.hide')"
            @click.stop="emit('toggle', column.name)"
          >
            <Eye v-if="!hiddenSet.has(column.name)" class="size-3 text-muted-foreground" />
            <EyeOff v-else class="size-3 text-muted-foreground/40" />
          </button>
          <!-- the pin freezes the column into the pane — the fast, always
               visible entry (the menu's freeze item is the same verb);
               hidden columns carry no pane slot to read, so it waits
               until the column is back -->
          <button
            v-if="!hiddenSet.has(column.name)"
            type="button"
            data-row-action
            class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-foreground/5"
            :title="pinnedSet.has(column.name) ? t('headerMenu.unfreeze') : t('headerMenu.freeze')"
            @click.stop="emit('pin', column.name)"
          >
            <Pin v-if="pinnedSet.has(column.name)" class="size-3 text-muted-foreground" />
            <PinOff v-else class="size-3 text-muted-foreground/40" />
          </button>
          <span v-else class="inline-block size-4 shrink-0" />
          <KeyRound v-if="column.is_primary" class="size-3 shrink-0 text-warning" />
          <Link2 v-else-if="relationSet.has(column.name)" class="size-3 shrink-0 text-primary" />
          <span
            class="truncate font-mono text-xs"
            :class="hiddenSet.has(column.name) ? 'text-muted-foreground/50' : ''"
          >
            {{ column.name }}
          </span>
          <!-- sort cycle: hidden columns carry no visible order to
               read — show it once the column is back -->
          <template v-if="!hiddenSet.has(column.name)">
            <ArrowUp
              v-if="sortStateOf(column.name) === 'asc'"
              data-row-action
              class="ml-auto size-3 shrink-0 text-muted-foreground"
              @click.stop="emit('sort', column.name)"
            />
            <ArrowDown
              v-else-if="sortStateOf(column.name) === 'desc'"
              data-row-action
              class="ml-auto size-3 shrink-0 text-muted-foreground"
              @click.stop="emit('sort', column.name)"
            />
            <ArrowUpDown
              v-else
              data-row-action
              class="ml-auto size-3 shrink-0 text-muted-foreground/60 opacity-0 group-hover:opacity-100 hover:text-foreground"
              @click.stop="emit('sort', column.name)"
            />
          </template>
          <span v-else class="ml-auto inline-block size-3 shrink-0" />
        </button>
      </template>
      <div
        v-if="draggingName && insertBeforeIndex === null"
        class="mx-1 my-0.5 h-0.5 rounded-full bg-primary"
      />
      <div v-if="matches.length === 0" class="px-2 py-1.5 text-2xs text-muted-foreground/60">
        {{ t('toolbar.noColumnsMatch') }}
      </div>
    </div>

    <!-- the dragged row's ghost, centered under the pointer -->
    <div
      v-if="draggingName && ghostColumn"
      class="pointer-events-none fixed left-0 top-0 z-50 flex items-center gap-1.5 rounded border border-border bg-popover px-2 py-1 shadow-lg"
      :style="{ transform: `translate(${ghostX}px, ${ghostY}px) translate(-50%, -50%)` }"
    >
      <KeyRound v-if="ghostColumn.is_primary" class="size-3 shrink-0 text-warning" />
      <Link2 v-else-if="relationSet.has(ghostColumn.name)" class="size-3 shrink-0 text-primary" />
      <span class="font-mono text-xs">{{ ghostColumn.name }}</span>
    </div>

    <UiEditMenu
      :input="searchField?.inputEl ?? null"
      :open="!!editMenu"
      :x="editMenu?.x ?? 0"
      :y="editMenu?.y ?? 0"
      @close="editMenu = null"
    />
  </div>
</template>
