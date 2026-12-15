<script setup lang="ts">
import { ref } from 'vue'
import { Copy, SquareCode, Table as TableIcon, Trash2 } from 'lucide-vue-next'
import { DropdownMenuItem, DropdownMenuPortal, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from 'reka-ui'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import { MENU_CARD_CLASS } from '@/components/ui/menuSurface'

const open = ref(false)
const x = ref(0)
const y = ref(0)

function toggle(event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  x.value = rect.left
  y.value = rect.bottom + 2
  open.value = !open.value
}
</script>

<template>
  <DocShell
    name="Popover Menu"
    purpose="The context/ top-bar menu (L1 elevation). Behavior comes from the Reka dropdown-menu family; the rows are PopoverItem shapes merged onto the items via as-child."
  >
    <DocSection title="Live">
      <UiButton variant="default" size="sm" @click="toggle">open menu</UiButton>
      <UiPopoverMenu :open="open" :x="x" :y="y" @close="open = false">
        <DropdownMenuItem as-child>
          <UiPopoverItem>
            <SquareCode class="size-2.5 text-muted-foreground" />
            New Query
            <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+T</span>
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child>
          <UiPopoverItem mono>
            <TableIcon class="size-2.5 text-muted-foreground" />
            shop.orders
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger as-child>
            <UiPopoverItem>
              <Copy class="size-2.5 text-muted-foreground" />
              Copy
            </UiPopoverItem>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent as-child :side-offset="2">
              <div :class="MENU_CARD_CLASS">
                <DropdownMenuItem as-child>
                  <UiPopoverItem>Value</UiPopoverItem>
                </DropdownMenuItem>
                <DropdownMenuItem as-child>
                  <UiPopoverItem>Row as CSV</UiPopoverItem>
                </DropdownMenuItem>
              </div>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <DropdownMenuItem as-child>
          <UiPopoverItem muted>
            Export…
            <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">planned</span>
          </UiPopoverItem>
        </DropdownMenuItem>
        <DropdownMenuItem as-child>
          <UiPopoverItem danger>
            <Trash2 class="size-2.5 text-error-text" />
            Delete
          </UiPopoverItem>
        </DropdownMenuItem>
      </UiPopoverMenu>
      <template #notes>
        Escape and backdrop press dismiss; the keyboard walks the rows.
        Rows: icon (optional, size-2.5), label, shortcut right-aligned in
        3xs muted. mono rows for database identifiers. danger rows mark
        destructive entries in the error tone. A submenu (the Reka Sub
        family) folds a growing group (2+ targets, related actions) and
        keeps the top level under 8 items. Unimplemented entries stay
        visible but muted with a planned tag — shells must not hide
        future actions; unavailable entries take a disabled item.
        Separators are a border-t div with mx-1.5 my-0.5; no third
        component for them. Keep a menu under 8 items — past that,
        group or move to a dialog.
      </template>
    </DocSection>
  </DocShell>
</template>

