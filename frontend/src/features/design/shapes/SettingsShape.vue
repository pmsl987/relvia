<script setup lang="ts">
/**
 * Settings page form (modal variant): a near-fullscreen layer over a
 * visible edge of the workspace — theme changes preview through the edge
 * without leaving the modal. Left category nav + top search + right
 * form; search is the primary path once categories multiply.
 */
import { ref } from 'vue'
import { X } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiSelect from '@/components/ui/UiSelect.vue'

const categories = [
  { key: 'appearance', label: 'Appearance', empty: false },
  { key: 'dataGrid', label: 'Data Grid', empty: false },
  { key: 'editor', label: 'Editor', empty: true },
  { key: 'connections', label: 'Connections', empty: true },
]
const active = ref('appearance')
const search = ref('')

const theme = ref('system')
const language = ref('zh')
const pageSize = ref('1000')
const nullStyle = ref('italic-gray')
const dateFormat = ref('driver')

const notes = [
  'Modal layer, inset ~6% on every side — the workspace stays visible as the previewing edge',
  'Left nav = categories, top = search, right = form; the only shape that scales past a dozen settings',
  'Categories with no settings yet render empty states (shell first), never placeholders in the nav',
  'Changes apply immediately (no OK/Cancel pair) — the edge is the preview',
]
</script>

<template>
  <section class="p-6">
    <h1 class="mb-1 text-lg font-semibold">Settings page</h1>
    <ul class="mb-6 max-w-2xl list-disc space-y-1 pl-4 text-xs text-muted-foreground">
      <li v-for="note in notes" :key="note">{{ note }}</li>
    </ul>

    <!-- workspace standing in for the app beneath the modal -->
    <div class="relative h-[480px] overflow-hidden rounded border border-border bg-muted/60">
      <div class="absolute inset-0 flex flex-col gap-2 p-4 opacity-60">
        <div class="h-7 rounded bg-card" />
        <div class="flex min-h-0 flex-1 gap-2">
          <div class="w-40 rounded bg-card" />
          <div class="flex-1 rounded bg-card" />
        </div>
      </div>

      <!-- the settings layer -->
      <div class="absolute inset-6 flex flex-col overflow-hidden rounded-lg border border-border bg-card shadow-3">
        <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
          <span class="text-xs font-semibold">Settings</span>
          <UiInput v-model="search" placeholder="Search settings" compact class="ml-2 w-56" />
          <span class="flex-1" />
          <button
            class="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
            title="Close"
          >
            <X class="size-3" />
          </button>
        </div>
        <div class="flex min-h-0 flex-1">
          <nav class="flex w-36 shrink-0 flex-col gap-0.5 border-r border-border p-1.5">
            <button
              v-for="category in categories"
              :key="category.key"
              class="cursor-pointer rounded px-1.5 py-1 text-left text-xs"
              :class="
                category.key === active
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
              "
              @click="active = category.key"
            >
              {{ category.label }}
            </button>
          </nav>

          <div class="min-w-0 flex-1 overflow-auto p-4">
            <!-- Appearance -->
            <div v-if="active === 'appearance'" class="max-w-md space-y-5">
              <div>
                <p class="mb-1.5 text-xs text-muted-foreground">Theme</p>
                <div class="flex gap-1">
                  <UiButton
                    v-for="item in [
                      { value: 'system', label: 'System' },
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]"
                    :key="item.value"
                    size="sm"
                    :variant="theme === item.value ? 'primary' : 'default'"
                    @click="theme = item.value"
                  >
                    {{ item.label }}
                  </UiButton>
                </div>
              </div>
              <div>
                <p class="mb-1.5 text-xs text-muted-foreground">Language</p>
                <div class="flex gap-1">
                  <UiButton size="sm" :variant="language === 'zh' ? 'primary' : 'default'" @click="language = 'zh'">
                    中文
                  </UiButton>
                  <UiButton size="sm" :variant="language === 'en' ? 'primary' : 'default'" @click="language = 'en'">
                    English
                  </UiButton>
                </div>
              </div>
            </div>

            <!-- Data Grid: the first real residents (values hardcoded today) -->
            <div v-else-if="active === 'dataGrid'" class="max-w-md space-y-5">
              <div>
                <p class="mb-1.5 text-xs text-muted-foreground">Rows per page</p>
                <UiSelect
                  v-model="pageSize"
                  :options="[
                    { value: '200', label: '200' },
                    { value: '500', label: '500' },
                    { value: '1000', label: '1000' },
                    { value: '5000', label: '5000' },
                  ]"
                  compact
                  class="w-32"
                />
              </div>
              <div>
                <p class="mb-1.5 text-xs text-muted-foreground">NULL display</p>
                <UiSelect
                  v-model="nullStyle"
                  :options="[
                    { value: 'italic-gray', label: 'NULL, italic gray' },
                    { value: 'plain', label: 'NULL, plain' },
                    { value: 'empty', label: '(empty)' },
                  ]"
                  compact
                  class="w-44"
                />
              </div>
              <div>
                <p class="mb-1.5 text-xs text-muted-foreground">Date format</p>
                <UiSelect
                  v-model="dateFormat"
                  :options="[
                    { value: 'driver', label: 'Driver format (2026-11-05 12:00:00)' },
                    { value: 'iso', label: 'ISO 8601' },
                  ]"
                  compact
                  class="w-64"
                />
              </div>
            </div>

            <!-- future categories: shell first -->
            <p v-else class="mt-6 text-center text-xs text-muted-foreground">
              No settings here yet.
            </p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
