<script setup lang="ts">
/**
 * Top-bar form: one h-7 strip of data-driven menus and nothing else —
 * no trailing icon buttons (settings lives in the Tools menu), no
 * duplicate entries across menus, theme quick-switch in View.
 */
import { computed, ref } from 'vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'

interface Entry {
  key: string
  shortcut?: string
  separatorAfter?: boolean
}

const menus = computed<Entry[][]>(() => [
  [
    { key: 'New Query', shortcut: 'Ctrl+T' },
    { key: 'Close Tab', shortcut: 'Ctrl+W' },
    { key: 'Export…', separatorAfter: true },
  ],
  [
    { key: 'Relations' },
    { key: 'Theme: Light' },
    { key: 'Theme: Dark' },
    { key: 'Theme: System', separatorAfter: true },
  ],
  [
    { key: 'Connections…' },
    { key: 'Settings…', shortcut: 'Ctrl+,', separatorAfter: true },
    { key: 'Global Search…', shortcut: 'Shift Shift' },
  ],
  [{ key: 'Keyboard Shortcuts' }, { key: 'About Kingfisher' }],
])
const titles = ['File', 'View', 'Tools', 'Help']

const openMenu = ref<number>(-1) // click a menu title to inspect its form
const menuX = ref(300)
const menuY = ref(96)

// The open menu's title button, handed to the popover as its trigger:
// a press there toggles the menu instead of dismissing it.
const titleEls = new Map<number, HTMLElement>()
function setTitleEl(index: number, el: unknown): void {
  if (el instanceof HTMLElement) titleEls.set(index, el)
  else titleEls.delete(index)
}
const activeTitleEl = computed(() =>
  openMenu.value >= 0 ? (titleEls.get(openMenu.value) ?? null) : null,
)

function place(event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menuX.value = rect.left
  menuY.value = rect.bottom + 2
}

function toggle(index: number, event: MouseEvent): void {
  if (openMenu.value === index) {
    openMenu.value = -1
    return
  }
  place(event)
  openMenu.value = index
}

// Menubar convention: once a menu is open, hovering another title
// switches to it without a click.
function switchTo(index: number, event: MouseEvent): void {
  if (openMenu.value < 0 || openMenu.value === index) return
  place(event)
  openMenu.value = index
}

const notes = [
  'One strip, h-7, menus only — global actions live inside menus, never as trailing icons',
  'Settings entry: Tools menu with Ctrl+, (Windows desktop convention); no gear button',
  'Theme quick-switch stays in View (high-frequency); the settings page holds the full set',
  'Every entry appears in exactly one menu; Export is a File concern, not a Tools one',
]
</script>

<template>
  <section class="p-6">
    <h1 class="mb-1 text-lg font-semibold">Top bar</h1>
    <ul class="mb-6 max-w-2xl list-disc space-y-1 pl-4 text-xs text-muted-foreground">
      <li v-for="note in notes" :key="note">{{ note }}</li>
    </ul>

    <!-- proposed strip, rendered at real size on a card -->
    <div class="overflow-hidden rounded border border-border">
      <div class="flex h-7 items-center gap-0.5 border-b border-border bg-background px-1 text-2xs">
        <button
          v-for="(title, index) in titles"
          :key="title"
          :ref="(el) => setTitleEl(index, el)"
          class="cursor-pointer rounded px-2 py-0.5"
          :class="openMenu === index ? 'bg-accent' : 'hover:bg-foreground/5'"
          @click="toggle(index, $event)"
          @mouseenter="switchTo(index, $event)"
        >
          {{ title }}
        </button>
        <span class="flex-1" />
        <!-- nothing else: the strip ends where the menus end -->
      </div>
      <div class="h-24 bg-card/50" />
    </div>

    <!-- the open menu, real popover form -->
    <UiPopoverMenu :open="openMenu >= 0" :x="menuX" :y="menuY" :trigger="activeTitleEl" @close="openMenu = -1">
      <template v-for="(entries, index) in menus" :key="index">
        <template v-for="entry in openMenu === index ? entries : []" :key="entry.key">
          <UiPopoverItem>{{ entry.key }}</UiPopoverItem>
          <div v-if="entry.separatorAfter" class="mx-1.5 my-0.5 border-t border-border" />
        </template>
      </template>
    </UiPopoverMenu>

    <!-- shortcut legends rendered inline as documentation -->
    <p class="mt-6 max-w-2xl text-3xs leading-4 text-muted-foreground/70">
      Shortcuts (Ctrl+T / Ctrl+W / Ctrl+, / Ctrl+K) render right-aligned in the real menu
      rows, as the real top bar already does.
    </p>
  </section>
</template>
