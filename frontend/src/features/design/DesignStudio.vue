<script setup lang="ts">
/**
 * Design studio (#/dev/design): the component reference and the product
 * forms, rendered with real primitives. The catalog page leads — the
 * flat primitive matrix for regression passes — followed by one page
 * per component with variants and usage rules, the proposed
 * product forms accepted here before implementation, and the dev
 * probes mounted live.
 */
import { computed, defineAsyncComponent, ref, type Component } from 'vue'
import { ArrowLeft } from 'lucide-vue-next'
import CatalogPage from './CatalogPage.vue'
import ColorDoc from './refs/ColorDoc.vue'
import BadgeDoc from './refs/BadgeDoc.vue'
import ButtonDoc from './refs/ButtonDoc.vue'
import CheckboxDoc from './refs/CheckboxDoc.vue'
import DialogDoc from './refs/DialogDoc.vue'
import DriverIconDoc from './refs/DriverIconDoc.vue'
import FileInputDoc from './refs/FileInputDoc.vue'
import IconButtonDoc from './refs/IconButtonDoc.vue'
import InputDoc from './refs/InputDoc.vue'
import MenuDoc from './refs/MenuDoc.vue'
import OverlayDoc from './refs/OverlayDoc.vue'
import PopoverDoc from './refs/PopoverDoc.vue'
import ResizeHandleDoc from './refs/ResizeHandleDoc.vue'
import SelectDoc from './refs/SelectDoc.vue'
import SegmentedDoc from './refs/SegmentedDoc.vue'
import SliderDoc from './refs/SliderDoc.vue'
import WindowDoc from './refs/WindowDoc.vue'
import StateBlockDoc from './refs/StateBlockDoc.vue'
import TabDoc from './refs/TabDoc.vue'
import TooltipDoc from './refs/TooltipDoc.vue'
import DensityRuler from './shapes/DensityRuler.vue'
import ErCanvasDoc from './shapes/ErCanvasDoc.vue'
import IndexPartsShape from './shapes/IndexPartsShape.vue'
import HeaderShape from './shapes/HeaderShape.vue'
import SchemaTreeShape from './shapes/SchemaTreeShape.vue'
import SettingsShape from './shapes/SettingsShape.vue'

// The cell-interaction probe: a live grid over mock data with its
// state mirrored — an interactive surface, not a static doc.
const GridProbe = defineAsyncComponent(() => import('@/features/dev/GridProbe.vue'))

interface Page {
  key: string
  label: string
  component: Component
}

const groups: { label: string; pages: Page[] }[] = [
  {
    label: 'Foundations',
    pages: [{ key: 'color', label: 'Color', component: ColorDoc }],
  },
  {
    label: 'Components',
    pages: [
      { key: 'catalog', label: 'Catalog', component: CatalogPage },
      { key: 'badge', label: 'Badge', component: BadgeDoc },
      { key: 'button', label: 'Button', component: ButtonDoc },
      { key: 'checkbox', label: 'Checkbox', component: CheckboxDoc },
      { key: 'dialog', label: 'Dialog', component: DialogDoc },
      { key: 'driver-icon', label: 'Driver Icon', component: DriverIconDoc },
      { key: 'file-input', label: 'File Input', component: FileInputDoc },
      { key: 'icon-button', label: 'Icon Button', component: IconButtonDoc },
      { key: 'input', label: 'Input', component: InputDoc },
      { key: 'menu', label: 'Popover Menu', component: MenuDoc },
      { key: 'overlay', label: 'Overlay', component: OverlayDoc },
      { key: 'popover', label: 'Popover', component: PopoverDoc },
      { key: 'resize', label: 'Resize Handle', component: ResizeHandleDoc },
      { key: 'select', label: 'Select', component: SelectDoc },
      { key: 'segmented', label: 'Segmented', component: SegmentedDoc },
      { key: 'slider', label: 'Slider', component: SliderDoc },
      { key: 'window', label: 'Window', component: WindowDoc },
      { key: 'state', label: 'State Panel', component: StateBlockDoc },
      { key: 'tab', label: 'Tab', component: TabDoc },
      { key: 'tooltip', label: 'Tooltip', component: TooltipDoc },
    ],
  },
  {
    label: 'Product forms',
    pages: [
      { key: 'header', label: 'Top bar', component: HeaderShape },
      { key: 'settings', label: 'Settings page', component: SettingsShape },
      { key: 'density', label: 'Density scale', component: DensityRuler },
      { key: 'er-canvas', label: 'ER canvas', component: ErCanvasDoc },
      { key: 'index-parts', label: 'Index parts editor', component: IndexPartsShape },
      { key: 'schema-tree', label: 'Schema tree', component: SchemaTreeShape },
    ],
  },
  {
    label: 'Probes',
    pages: [{ key: 'grid-probe', label: 'Grid probe', component: GridProbe }],
  },
]

const allPages = groups.flatMap((group) => group.pages)
const active = ref('catalog')
const activePage = computed(() => allPages.find((page) => page.key === active.value) ?? allPages[0])

// Templates cannot reach globals — a clearing jump back to the shell.
function back(): void {
  location.hash = ''
}
</script>

<template>
  <div class="flex h-screen bg-background text-foreground">
    <nav class="flex w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border p-2">
      <p class="mb-2 px-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
        Design Studio
      </p>
      <!-- clearing the hash returns to the shell -->
      <button
        class="mb-2 flex cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-left text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        @click="back"
      >
        <ArrowLeft class="size-3" />
        Back
      </button>
      <template v-for="group in groups" :key="group.label">
        <p class="mt-2 mb-1 px-1.5 text-3xs font-semibold tracking-wide text-muted-foreground/60 uppercase">
          {{ group.label }}
        </p>
        <button
          v-for="page in group.pages"
          :key="page.key"
          class="cursor-pointer rounded px-1.5 py-1 text-left text-xs"
          :class="
            page.key === active
              ? 'bg-accent font-medium text-foreground'
              : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
          "
          @click="active = page.key"
        >
          {{ page.label }}
        </button>
      </template>
    </nav>
    <main class="min-w-0 flex-1 overflow-auto">
      <component :is="activePage.component" />
    </main>
  </div>
</template>
