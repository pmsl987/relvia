<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { rpc } from './api/rpc'
import { setLocale, type Locale } from './lib/i18n'
import { useTheme } from './lib/theme'

const { t, locale } = useI18n()
const { theme, toggle: toggleTheme } = useTheme()

const nextLocale = computed<Locale>(() => (locale.value === 'zh' ? 'en' : 'zh'))

const version = ref<string>('…')
const error = ref<string>('')

onMounted(async () => {
  try {
    const pong = await rpc<{ version: string }>('system.ping')
    version.value = pong.version
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
})
</script>

<template>
  <main class="flex min-h-screen items-center justify-center bg-background text-foreground">
    <div class="text-center">
      <h1 class="text-2xl font-semibold tracking-tight">{{ t('app.title') }}</h1>
      <p class="mt-2 text-sm text-muted-foreground">
        <template v-if="error">{{ error }}</template>
        <template v-else-if="version">{{ t('app.backendVersion', { version: version }) }}</template>
        <template v-else>{{ t('app.connecting') }}</template>
      </p>
      <p class="mt-6 space-x-2 text-xs text-muted-foreground">
        <button class="rounded border border-border px-2 py-1 hover:bg-accent" @click="toggleTheme">
          {{ theme === 'dark' ? 'light' : 'dark' }}
        </button>
        <button class="rounded border border-border px-2 py-1 hover:bg-accent" @click="setLocale(nextLocale)">
          {{ nextLocale === 'zh' ? '中文' : 'en' }}
        </button>
      </p>
    </div>
  </main>
</template>
