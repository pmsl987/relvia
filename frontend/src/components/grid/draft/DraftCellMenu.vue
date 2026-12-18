<script setup lang="ts" generic="Id">
/**
 * The draft grid's cell menu renderer: the declared entries in order,
 * visibility filtered against the open scope; dividers break the run
 * (the stray ones collapse — menu.ts's guard), groups become a
 * submenu. Behavior — keyboard walk, highlight, sub-menu open, item
 * selection — comes from the Reka dropdown-menu family; the rows keep
 * the shared shape. A verb runs against the scope snapshot after the
 * menu closes; the renderer's staleness test (an open-time snapshot
 * whose world has moved on) voids the pick — the menu closes and
 * nothing runs.
 */
import { computed } from 'vue'
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from 'reka-ui'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'
import { ChevronRight } from 'lucide-vue-next'
import { collapseDividers, type MenuEntry, type MenuGroup, type MenuScope, type MenuItem } from './menu'

const props = defineProps<{
  entries: MenuEntry<Id>[]
  scope: MenuScope<Id> | null
  /** The snapshot's staleness test at pick time; absent = never stale. */
  stale?: (scope: MenuScope<Id>) => boolean
}>()

const emit = defineEmits<{ close: [] }>()

const visibleEntries = computed(() => {
  const open = props.scope
  if (!open) return []
  return collapseDividers(
    props.entries.filter((entry) => (entry.visible ? entry.visible(open) : true)),
  )
})

/** The child list renders directly from the group's own derivation. */
function childrenOf(group: MenuGroup<Id>): MenuItem<Id>[] {
  return props.scope ? group.children(props.scope) : []
}

function run(item: MenuItem<Id>): void {
  const open = props.scope
  if (!open) return
  emit('close')
  if (props.stale?.(open)) return
  item.run(open)
}
</script>

<template>
  <UiPopoverMenu :open="!!scope" :x="scope?.x ?? 0" :y="scope?.y ?? 0" @close="emit('close')">
    <template v-if="scope">
      <template v-for="entry in visibleEntries" :key="entry.verb">
        <div v-if="'divider' in entry" class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuSub v-else-if="'children' in entry">
          <DropdownMenuSubTrigger as-child>
            <UiPopoverItem>
              <component :is="entry.icon" class="size-2.5 shrink-0" />
              {{ entry.label(scope) }}
              <span
                v-if="entry.note"
                class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
              >
                {{ entry.note(scope) }}
              </span>
              <ChevronRight class="ml-auto size-2.5 shrink-0" />
            </UiPopoverItem>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent as-child :side-offset="2">
              <div :class="MENU_CARD_CLASS">
                <DropdownMenuItem
                  v-for="child in childrenOf(entry)"
                  :key="child.verb"
                  as-child
                  @select="run(child)"
                >
                  <UiPopoverItem :mono="child.mono === true" :muted="child.muted === true">
                    <component :is="child.icon" class="size-2.5 shrink-0" />
                    {{ child.label(scope) }}
                    <span
                      v-if="child.note"
                      class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
                    >
                      {{ child.note(scope) }}
                    </span>
                  </UiPopoverItem>
                </DropdownMenuItem>
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuItem
          v-else
          as-child
          :disabled="entry.disabled ? entry.disabled(scope) : false"
          @select="run(entry)"
        >
          <UiPopoverItem>
            <component :is="entry.icon" class="size-2.5 shrink-0" />
            {{ entry.label(scope) }}
            <span
              v-if="entry.note"
              class="ml-auto shrink-0 text-3xs text-muted-foreground/60"
            >
              {{ entry.note(scope) }}
            </span>
          </UiPopoverItem>
        </DropdownMenuItem>
      </template>
    </template>
  </UiPopoverMenu>
</template>
