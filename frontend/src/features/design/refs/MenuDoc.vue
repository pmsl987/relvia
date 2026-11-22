<script setup lang="ts">
import { ref } from 'vue'
import { Copy, SquareCode, Table as TableIcon, Trash2 } from 'lucide-vue-next'
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiPopoverItem from '@/components/ui/UiPopoverItem.vue'
import UiPopoverMenu from '@/components/ui/UiPopoverMenu.vue'
import UiSubmenuItem from '@/components/ui/UiSubmenuItem.vue'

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
    purpose="The context/ top-bar menu (L1 elevation). Menu rows are PopoverItems; the pair is one pattern."
  >
    <DocSection title="Live">
      <UiButton variant="default" size="sm" @click="toggle">open menu</UiButton>
      <UiPopoverMenu :open="open" :x="x" :y="y" @close="open = false">
        <UiPopoverItem>
          <SquareCode class="size-2.5 text-muted-foreground" />
          New Query
          <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">Ctrl+T</span>
        </UiPopoverItem>
        <UiPopoverItem mono>
          <TableIcon class="size-2.5 text-muted-foreground" />
          shop.orders
        </UiPopoverItem>
        <UiSubmenuItem>
          <Copy class="size-2.5 text-muted-foreground" />
          Copy
          <template #submenu>
            <UiPopoverItem>Value</UiPopoverItem>
            <UiPopoverItem>Row as CSV</UiPopoverItem>
          </template>
        </UiSubmenuItem>
        <div class="mx-1.5 my-0.5 border-t border-border" />
        <UiPopoverItem class="cursor-default text-muted-foreground/60">
          Export…
          <span class="ml-auto shrink-0 text-3xs text-muted-foreground/60">planned</span>
        </UiPopoverItem>
        <UiPopoverItem danger>
          <Trash2 class="size-2.5 text-error-text" />
          Delete
        </UiPopoverItem>
      </UiPopoverMenu>
      <template #notes>
        Escape and backdrop click dismiss. Rows: icon (optional, size-2.5),
        label, shortcut right-aligned in 3xs muted. mono rows for database
        identifiers. danger rows mark destructive entries in the error
        tone. A SubmenuItem expands its submenu slot on hover —
        use it to fold a growing group (2+ targets, related actions) and
        keep the top level under 8 items; the flyout flips at the
        viewport edge. Unimplemented entries stay visible but muted with
        a planned tag — shells must not hide future actions. Separators
        are a border-t div with mx-1.5 my-0.5; no third component for
        them. Keep a menu under 8 items — past that, group or move to a
        dialog.
      </template>
    </DocSection>
  </DocShell>
</template>

