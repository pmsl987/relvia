<script setup lang="ts">
/**
 * Appearance settings: theme (visual swatch cards), UI scale, and
 * language. Writes through the appearance composposables; reads no
 * props — the settings shell owns layout, this owns the form.
 */
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import { setLocale } from '@/lib/i18n'
import { useTheme, useUiScale, type ThemeMode, type UiScale } from '@/lib/theme'

const { t, locale } = useI18n()
const { mode, setMode } = useTheme()
const { scale, setScale } = useUiScale()

/** Theme picks are visual — each option previews as a mini window
 *  instead of a text button. Palette classes are fixed on purpose:
 *  the swatch shows the other theme's look regardless of the active
 *  one (Tailwind palette classes, not tokens, so they never follow
 *  the live theme). */
interface ThemeCard {
  value: ThemeMode
  label: string
  surface: string
  chrome: string
  block: string
}

const themeCards: ThemeCard[] = [
  {
    value: 'system',
    label: t('settings.themeSystem'),
    surface: 'bg-gradient-to-r from-white to-zinc-900',
    chrome: 'bg-zinc-500/30',
    block: 'bg-zinc-500/30',
  },
  {
    value: 'light',
    label: t('settings.themeLight'),
    surface: 'bg-white',
    chrome: 'bg-zinc-100',
    block: 'bg-zinc-200',
  },
  {
    value: 'dark',
    label: t('settings.themeDark'),
    surface: 'bg-zinc-900',
    chrome: 'bg-zinc-800',
    block: 'bg-zinc-700',
  },
]

const scaleSteps: { value: UiScale; label: string }[] = (
  ['90', '100', '110', '125'] as const
).map((step) => ({ value: step, label: `${step}%` }))
</script>

<template>
  <div class="max-w-md space-y-5">
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.theme') }}</p>
      <div class="flex gap-2">
        <button
          v-for="card in themeCards"
          :key="card.value"
          class="flex w-24 cursor-pointer flex-col gap-1 rounded-md border p-1"
          :class="
            mode === card.value ? 'border-primary' : 'border-border hover:border-muted-foreground/40'
          "
          :title="card.label"
          @click="setMode(card.value)"
        >
          <span class="block h-14 overflow-hidden rounded" :class="card.surface">
            <span :class="card.chrome" class="block h-2" />
            <span class="flex gap-1 p-1">
              <span :class="card.chrome" class="block h-8 w-3 rounded" />
              <span class="flex flex-1 flex-col gap-1">
                <span :class="card.block" class="block h-1.5 rounded" />
                <span :class="card.block" class="block h-1.5 w-2/3 rounded" />
              </span>
            </span>
          </span>
          <span
            class="text-center text-3xs"
            :class="mode === card.value ? 'font-medium text-foreground' : 'text-muted-foreground'"
          >
            {{ card.label }}
          </span>
        </button>
      </div>
    </div>
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.scale') }}</p>
      <div class="flex gap-1">
        <UiButton
          v-for="step in scaleSteps"
          :key="step.value"
          size="sm"
          :variant="scale === step.value ? 'primary' : 'default'"
          @click="setScale(step.value)"
        >
          {{ step.label }}
        </UiButton>
      </div>
    </div>
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.language') }}</p>
      <div class="flex gap-1">
        <UiButton size="sm" :variant="locale === 'zh' ? 'primary' : 'default'" @click="setLocale('zh')">
          中文
        </UiButton>
        <UiButton size="sm" :variant="locale === 'en' ? 'primary' : 'default'" @click="setLocale('en')">
          English
        </UiButton>
      </div>
    </div>
  </div>
</template>
