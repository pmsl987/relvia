<script setup lang="ts">
/**
 * Settings shell: a centered modal with a dim backdrop — focus is
 * trapped inside, clicking the backdrop does nothing (a heavy page
 * deserves a deliberate Escape or the close button). Owns layout,
 * category navigation, cross-category search, and the focus contract;
 * the forms live in per-category section components registered below
 * (adding a category = adding a section file plus one entry).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from 'lucide-vue-next'
import UiInput from '@/components/ui/UiInput.vue'
import AppearanceSection from './sections/AppearanceSection.vue'
import DataGridSection from './sections/DataGridSection.vue'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

const sections: { key: string; component: Component }[] = [
  { key: 'appearance', component: AppearanceSection },
  { key: 'dataGrid', component: DataGridSection },
]
// Categories without a section yet stay listed and render an empty
// state — the shell-first contract, never placeholder entries.
const categories = [
  ...sections.map((section) => ({ key: section.key })),
  { key: 'editor' },
  { key: 'connections' },
] as const
type CategoryKey = (typeof categories)[number]['key']
const active = ref<CategoryKey>('appearance')
const activeSection = computed(
  () => sections.find((section) => section.key === active.value)?.component,
)

// Every setting's title, for cross-category search; jumping lands on
// the owning category. Section titles stay here (one pane-level view
// over all of them), while the forms stay in their sections.
const registry: { category: CategoryKey; titleKey: string }[] = [
  { category: 'appearance', titleKey: 'settings.theme' },
  { category: 'appearance', titleKey: 'settings.scale' },
  { category: 'appearance', titleKey: 'settings.language' },
  { category: 'dataGrid', titleKey: 'settings.pageSize' },
  { category: 'dataGrid', titleKey: 'settings.nullStyle' },
]
const search = ref('')
const searching = computed(() => search.value.trim() !== '')
const searchHits = computed(() => {
  const needle = search.value.trim().toLowerCase()
  if (!needle) return []
  return registry.filter((entry) => t(entry.titleKey).toLowerCase().includes(needle))
})
function jumpTo(category: CategoryKey): void {
  active.value = category
  search.value = ''
}

// --- modal focus contract: entry focuses the search, Tab cycles
// inside the layer, Escape closes (search clears first). ---
const layer = ref<HTMLElement | null>(null)

watch(layer, async (el) => {
  // The search box is the layer's first focusable element.
  if (el) await nextTick(() => el.querySelector<HTMLElement>('input')?.focus())
})

const FOCUSABLE = 'button, input, select, [tabindex]:not([tabindex="-1"])'

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    if (search.value) search.value = ''
    else emit('close')
    return
  }
  if (event.key !== 'Tab') return
  const focusables = layer.value?.querySelectorAll<HTMLElement>(FOCUSABLE)
  if (!focusables || focusables.length === 0) return
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const current = document.activeElement
  const inside = current instanceof Node && layer.value?.contains(current)
  if (event.shiftKey && (!inside || current === first)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && (!inside || current === last)) {
    event.preventDefault()
    first.focus()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-40 bg-foreground/10">
      <div
        ref="layer"
        class="absolute top-1/2 left-1/2 flex h-[39rem] w-[58.5rem] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-3"
      >
        <!-- header mirrors the body's column split: the title owns the nav
             column (same width, same border) so the divider runs through -->
        <div class="flex h-9 shrink-0 items-center border-b border-border">
          <div class="flex w-36 shrink-0 items-center border-r border-border px-3">
            <span class="text-xs font-semibold">{{ t('settings.title') }}</span>
          </div>
          <div class="flex min-w-0 flex-1 items-center justify-end px-4">
            <button
              class="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              :title="t('workspace.close')"
              @click="emit('close')"
            >
              <X class="size-3" />
            </button>
          </div>
        </div>
        <div class="flex min-h-0 flex-1">
          <nav class="flex w-36 shrink-0 flex-col gap-0.5 border-r border-border p-1.5">
            <!-- search lives with the navigation it filters (the search
                 targets categories and their settings, not the form) -->
            <UiInput
              v-model="search"
              :placeholder="t('settings.searchPlaceholder')"
              compact
              class="mb-1.5"
            />
            <button
              v-for="category in categories"
              :key="category.key"
              class="cursor-pointer rounded px-1.5 py-1 text-left text-xs"
              :class="
                category.key === active && !searching
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
              "
              @click="jumpTo(category.key)"
            >
              {{ t(`settings.categories.${category.key}`) }}
            </button>
          </nav>

          <div class="min-w-0 flex-1 overflow-auto p-4">
            <!-- search takes over the pane -->
            <div v-if="searching" class="max-w-md space-y-1">
              <button
                v-for="hit in searchHits"
                :key="hit.titleKey"
                class="flex w-full cursor-pointer items-center justify-between rounded px-1.5 py-1 text-left text-xs hover:bg-foreground/5"
                @click="jumpTo(hit.category)"
              >
                {{ t(hit.titleKey) }}
                <span class="text-3xs text-muted-foreground">
                  {{ t(`settings.categories.${hit.category}`) }}
                </span>
              </button>
              <p v-if="searchHits.length === 0" class="mt-6 text-center text-xs text-muted-foreground">
                {{ t('palette.empty') }}
              </p>
            </div>

            <!-- the category title anchors the pane; the form follows -->
            <template v-else>
              <h2 class="mb-4 text-sm font-semibold text-foreground">
                {{ t(`settings.categories.${active}`) }}
              </h2>
              <component :is="activeSection" v-if="activeSection" />
              <p v-else class="mt-6 text-center text-xs text-muted-foreground">
                {{ t('settings.emptyCategory') }}
              </p>
            </template>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>
