<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { rpc } from '@/api/rpc'
import UiButton from '@/components/ui/UiButton.vue'
import ConnectionsView from '@/features/connections/ConnectionsView.vue'
import UiCatalog from '@/features/dev/UiCatalog.vue'
import SchemaTree from '@/features/schema-tree/SchemaTree.vue'
import { setLocale, type Locale } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'

const { t, locale } = useI18n()
const { theme, toggle: toggleTheme } = useTheme()

const nextLocale = computed<Locale>(() => (locale.value === 'zh' ? 'en' : 'zh'))

type MainView = 'welcome' | 'connections'
const mainView = ref<MainView>('welcome')

// Dev-only catalog route: #/dev/ui renders the primitives matrix.
const isDevCatalog = ref(location.hash === '#/dev/ui')
const onHashChange = () => (isDevCatalog.value = location.hash === '#/dev/ui')
onMounted(() => window.addEventListener('hashchange', onHashChange))

const backendVersion = ref('')
onMounted(async () => {
  try {
    backendVersion.value = (await rpc<{ version: string }>('system.ping')).version
  } catch {
    backendVersion.value = ''
  }
})
</script>

<template>
  <!-- dev catalog: bypasses the shell on purpose -->
  <UiCatalog v-if="isDevCatalog" class="h-screen bg-background text-foreground" />

  <div v-else class="flex h-screen flex-col bg-background text-foreground">
    <!-- top bar -->
    <header class="flex h-9 shrink-0 items-center justify-between border-b border-border px-3">
      <div class="flex items-center gap-4">
        <span class="text-sm font-semibold tracking-tight">{{ t('app.title') }}</span>
        <nav class="flex gap-1">
          <UiButton
            variant="ghost"
            size="sm"
            :class="mainView === 'connections' ? 'bg-accent' : ''"
            @click="mainView = 'connections'"
          >
            {{ t('connections.title') }}
          </UiButton>
        </nav>
      </div>
      <div class="flex gap-2">
        <UiButton variant="default" size="sm" @click="toggleTheme">
          {{ theme === 'dark' ? 'light' : 'dark' }}
        </UiButton>
        <UiButton variant="default" size="sm" @click="setLocale(nextLocale)">
          {{ nextLocale === 'zh' ? '中文' : 'en' }}
        </UiButton>
      </div>
    </header>

    <!-- workbench body -->
    <div class="flex min-h-0 flex-1">
      <aside class="flex w-60 shrink-0 flex-col overflow-hidden border-r border-border">
        <SchemaTree />
      </aside>

      <main class="flex-1 overflow-hidden">
        <ConnectionsView v-if="mainView === 'connections'" />
        <div v-else class="flex h-full items-center justify-center">
          <p class="text-sm text-muted-foreground">{{ t('app.welcome') }}</p>
        </div>
      </main>
    </div>

    <!-- status bar -->
    <footer
      class="flex h-6 shrink-0 items-center justify-between border-t border-border px-3 font-mono text-[10px] text-muted-foreground"
    >
      <span>{{ t('status.ready') }}</span>
      <span v-if="backendVersion">v{{ backendVersion }}</span>
    </footer>
  </div>
</template>
