<script setup lang="ts">
/**
 * Top menu bar (shell chrome): data-driven menus on one strip — the
 * entries table doubles as the seed of a future command registry. Owns
 * opening, sweep-switching, and dismissal; what an entry does stays
 * with the host (emit), so the bar never learns about stores or
 * dialogs. Submenu entries fly out inside the parent card (absolute,
 * left-full) — the popover's dismissal (outside press, Escape, scroll)
 * then covers both layers without a second floating surface.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, ChevronRight } from 'lucide-vue-next'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { menus, type MenuAction } from '@/lib/commands'

const emit = defineEmits<{
  action: [action: MenuAction]
}>()

const { t } = useI18n()

const openMenu = ref<{ key: string; x: number; y: number } | null>(null)
// The submenu whose flyout is open within the open menu; hovering any
// other row closes it (native menubar behavior).
const openSub = ref<string | null>(null)

// The open menu's title button, handed to the popover as its trigger:
// a press there toggles the menu instead of dismissing it (the
// popover's own exemption — see UiPopoverMenu).
const titleEls = new Map<string, HTMLElement>()
function setTitleEl(key: string, el: unknown): void {
  if (el instanceof HTMLElement) titleEls.set(key, el)
  else titleEls.delete(key)
}
const activeTitleEl = computed(() =>
  openMenu.value ? (titleEls.get(openMenu.value.key) ?? null) : null,
)

function onTitleClick(menuKey: string, event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (openMenu.value?.key === menuKey) {
    openMenu.value = null
    return
  }
  openSub.value = null
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

// Menubar convention: once a menu is open, hovering another title
// switches to it without a click.
function onTitleHover(menuKey: string, event: MouseEvent): void {
  if (!openMenu.value || openMenu.value.key === menuKey) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  openSub.value = null
  openMenu.value = { key: menuKey, x: rect.left, y: rect.bottom + 2 }
}

function run(action: MenuAction): void {
  openMenu.value = null
  openSub.value = null
  emit('action', action)
}
</script>

<template>
  <div class="flex h-7 shrink-0 items-center gap-0.5 border-b border-border bg-background px-1 text-2xs">
    <div v-for="menu in menus" :key="menu.key" class="relative">
      <button
        :ref="(el) => setTitleEl(menu.key, el)"
        class="cursor-pointer rounded px-2 py-0.5"
        :class="openMenu?.key === menu.key ? 'bg-accent' : 'hover:bg-foreground/5'"
        @click="onTitleClick(menu.key, $event)"
        @mouseenter="onTitleHover(menu.key, $event)"
      >
        {{ t(`menu.${menu.key}`) }}
      </button>
    </div>
    <UiPopoverMenu
      :open="openMenu?.key !== undefined && menus.some((m) => m.key === openMenu?.key)"
      :x="openMenu?.x ?? 0"
      :y="openMenu?.y ?? 0"
      :trigger="activeTitleEl"
      @close="openMenu = null"
    >
      <template v-for="menu in menus" :key="menu.key">
        <template v-for="action in openMenu?.key === menu.key ? menu.items : []" :key="action.key">
          <!-- a submenu row opens a flyout beside the card; the flyout
               lives inside this card so every dismissal path (outside
               press, Escape, scroll) closes both layers at once -->
          <div v-if="action.children" class="relative">
            <UiPopoverItem
              @click="openSub = openSub === action.key ? null : action.key"
              @mouseenter="openSub = action.key"
            >
              {{ t(`menuItems.${menu.key}.${action.key}.label`) }}
              <ChevronRight class="ml-auto size-2.5 shrink-0 text-muted-foreground/60" />
            </UiPopoverItem>
            <div
              v-if="openSub === action.key"
              class="absolute left-full top-0 z-10 ml-1 w-36 rounded-md border border-border bg-popover/90 p-1 text-3xs text-foreground shadow-2 backdrop-blur-md"
            >
              <UiPopoverItem v-for="child in action.children" :key="child.key" @click="run(child)">
                <!-- the check column keeps every row's label aligned -->
                <span class="w-3 shrink-0 text-foreground">
                  <Check v-if="child.checked?.()" class="size-2.5" />
                </span>
                {{ t(`menuItems.${menu.key}.${action.key}.${child.key}`) }}
              </UiPopoverItem>
            </div>
          </div>
          <UiPopoverItem
            v-else
            :class="action.planned ? 'cursor-default text-muted-foreground/60' : ''"
            @click="run(action)"
            @mouseenter="openSub = null"
          >
            {{ t(`menuItems.${menu.key}.${action.key}`) }}
            <span v-if="action.shortcut" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ action.shortcut }}
            </span>
            <span v-else-if="action.planned" class="ml-auto shrink-0 text-3xs text-muted-foreground/60">
              {{ t('editorMenu.planned') }}
            </span>
          </UiPopoverItem>
        </template>
      </template>
    </UiPopoverMenu>
  </div>
</template>
