<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ConnectionsView from '@/features/connections/ConnectionsView.vue'
import { setLocale, type Locale } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'

const { t, locale } = useI18n()
const { theme, toggle: toggleTheme } = useTheme()

const nextLocale = computed<Locale>(() => (locale.value === 'zh' ? 'en' : 'zh'))
</script>

<template>
  <div class="flex min-h-screen flex-col bg-background text-foreground">
    <header class="flex items-center justify-between border-b border-border px-4 py-2">
      <span class="text-sm font-semibold tracking-tight">{{ t('app.title') }}</span>
      <div class="flex gap-2 text-xs text-muted-foreground">
        <button
          class="rounded border border-border px-2 py-1 hover:bg-accent"
          @click="toggleTheme"
        >
          {{ theme === 'dark' ? 'light' : 'dark' }}
        </button>
        <button
          class="rounded border border-border px-2 py-1 hover:bg-accent"
          @click="setLocale(nextLocale)"
        >
          {{ nextLocale === 'zh' ? '中文' : 'en' }}
        </button>
      </div>
    </header>
    <ConnectionsView />
  </div>
</template>
