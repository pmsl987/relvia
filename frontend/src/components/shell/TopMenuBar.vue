<script setup lang="ts">
/**
 * Top menu bar (shell chrome): data-driven menus on one strip — the
 * entries table doubles as the seed of a future command registry. Owns
 * opening, sweep-switching, and dismissal; what an entry does stays
 * with the host (emit), so the bar never learns about stores or
 * dialogs.
 */
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Settings } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'

export interface MenuAction {
  key: string
  shortcut?: string
  planned?: boolean
}

interface Menu {
  key: string
  items: MenuAction[]
}

const emit = defineEmits<{
  action: [action: MenuAction]
  openSettings: []
}>()

const { t } = useI18n()

const menus: Menu[] = [
  {
    key: 'file',
    items: [
      { key: 'newQuery', shortcut: 'Ctrl+T' },
      { key: 'closeTab', shortcut: 'Ctrl+W', planned: true },
      { key: 'export', planned: true },
    ],
  },
  {
    key: 'view',
    items: [
      { key: 'themeLight' },
      { key: 'themeDark' },
      { key: 'themeSystem' },
      { key: 'relations' },
      { key: 'ddl' },
    ],
  },
  {
    key: 'tools',
    items: [
      { key: 'connections' },
      { key: 'relations' },
      { key: 'commandPalette', shortcut: 'Ctrl+K', planned: true },
    ],
  },
  {
    key: 'help',
    items: [
      { key: 'shortcuts', planned: true },
      { key: 'about', planned: true },
    ],
  },
]

const openMenu = ref<{ key: string; x: number; y: number } | null>(null)

function onTitleClick(menuKey: string, event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (openMenu.value?.key === menuKey) {
    openMenu.value = null
    return
  }
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

// Menubar convention: once a menu is open, hovering another title
// switches to it without a click.
function onTitleHover(menuKey: string, event: MouseEvent): void {
  if (!openMenu.value || openMenu.value.key === menuKey) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

function run(action: MenuAction): void {
  openMenu.value = null
  emit('action', action)
}
</script>

<template>
  <div class="flex h-7 shrink-0 items-center gap-0.5 border-b border-border bg-background px-1 text-2xs">
    <div v-for="menu in menus" :key="menu.key" class="relative">
      <button
        class="cursor-pointer rounded px-2 py-0.5"
        :class="openMenu?.key === menu.key ? 'bg-accent' : 'hover:bg-foreground/5'"
        @click="onTitleClick(menu.key, $event)"
        @mouseenter="onTitleHover(menu.key, $event)"
        @mousedown.stop
      >
        {{ t(`menu.${menu.key}`) }}
      </button>
    </div>
    <UiPopoverMenu
      :open="openMenu?.key !== undefined && menus.some((m) => m.key === openMenu?.key)"
      :x="openMenu?.x ?? 0"
      :y="openMenu?.y ?? 0"
      @close="openMenu = null"
    >
      <template v-for="menu in menus" :key="menu.key">
        <UiPopoverItem
          v-for="action in openMenu?.key === menu.key ? menu.items : []"
          :key="action.key"
          :class="action.planned ? 'cursor-default text-muted-foreground/60' : ''"
          @click="run(action)"
        >
          {{ t(`menu.${menu.key}.${action.key}`) }}
          <span v-if="action.shortcut" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
            {{ action.shortcut }}
          </span>
          <span v-else-if="action.planned" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
            {{ t('editorMenu.planned') }}
          </span>
        </UiPopoverItem>
      </template>
    </UiPopoverMenu>
    <span class="flex-1" />
    <UiButton variant="ghost" size="sm" :title="t('settings.title')" @click="emit('openSettings')">
      <Settings class="size-3" />
    </UiButton>
  </div>
</template>
