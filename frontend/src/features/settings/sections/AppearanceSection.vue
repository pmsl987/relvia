<script setup lang="ts">
/**
 * Appearance settings in two groups: style (theme, chrome tone,
 * shadow strength) and typography (scale, fonts, data size), plus
 * language. Writes through the appearance composposables; reads no
 * props — the settings shell owns layout, this owns the form.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import { setLocale } from '@/lib/i18n'
import {
  fontAvailable,
  useTheme,
  useUiScale,
  useFontPrefs,
  useHierarchyPrefs,
  useSurfacePreset,
  resolved,
  type SurfacePreset,
  type ThemeMode,
  type UiScale,
} from '@/lib/theme'

const { t, locale } = useI18n()
const { mode, setMode } = useTheme()
const { scale, scaleRange, setScale } = useUiScale()
const { fontPrefs, fontSteps, setFontPrefs } = useFontPrefs()
const { hierarchy, setHierarchy } = useHierarchyPrefs()
const { surface, setSurface } = useSurfacePreset()

// The hierarchy dials edit the theme the user is looking at; each
// theme keeps its own values.
const activeTheme = computed(() => resolved(mode.value))
const tonePick = computed({
  get: () => hierarchy.value[activeTheme.value].tone,
  set: (value: number) => setHierarchy({ [activeTheme.value]: { tone: value } }),
})
const shadowPick = computed({
  get: () => hierarchy.value[activeTheme.value].shadow,
  set: (value: number) => setHierarchy({ [activeTheme.value]: { shadow: value } }),
})

const scalePick = computed({
  get: () => Number(scale.value),
  set: (value: number) => setScale(String(value) as UiScale),
})
const fontPick = computed({
  get: () => fontPrefs.value.dataFontSize,
  set: (value: number) => setFontPrefs({ dataFontSize: value }),
})

// Offered faces are filtered by what the machine really has; a picked
// face that later disappears degrades to the fallback in the stack.
// The first entry is the default (value '' — no override), named by
// the face the stack actually resolves to on this machine.
const monoDefault = ['SF Mono', 'Fira Code', 'JetBrains Mono', 'Consolas'].find(fontAvailable) ?? ''
const sansDefault = fontAvailable('Segoe UI') ? 'Segoe UI' : ''
const monoFaces = ['Consolas', 'Cascadia Mono', 'JetBrains Mono', 'Courier New'].filter(fontAvailable)
const sansFaces = ['Segoe UI', 'Microsoft YaHei', 'Noto Sans SC'].filter(fontAvailable)

const monoOption = computed(() => [
  { value: '', label: `${monoDefault}${t('settings.fontDefaultSuffix')}` },
  ...monoFaces.filter((face) => face !== monoDefault).map((face) => ({ value: face, label: face })),
])
const sansOption = computed(() => [
  { value: '', label: `${sansDefault}${t('settings.fontDefaultSuffix')}` },
  ...sansFaces.filter((face) => face !== sansDefault).map((face) => ({ value: face, label: face })),
])
const monoPick = computed({
  get: () => fontPrefs.value.mono,
  set: (value: string) => setFontPrefs({ mono: value }),
})
const sansPick = computed({
  get: () => fontPrefs.value.sans,
  set: (value: string) => setFontPrefs({ sans: value }),
})

/** Preset picks are visual too — the same mini-window grammar as the
 * theme cards: the swatch previews the preset's own separation (a
 * deeper chrome and a bordered, shadowed card read as "pulled
 * apart"; the flat one reads as the softer look). Fixed zinc palette
 * classes, so the preview never follows the live theme. */
interface PresetCard {
  value: SurfacePreset
  label: string
  surface: string
  card: string
  band: string
}

const presetCards: PresetCard[] = [
  {
    value: 'modern',
    label: t('settings.presetModern'),
    surface: 'bg-zinc-100',
    card: '',
    band: 'bg-zinc-200',
  },
  {
    value: 'retro',
    label: t('settings.presetRetro'),
    surface: 'bg-zinc-200',
    card: 'border border-zinc-400 shadow-1',
    band: 'bg-zinc-400',
  },
]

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
</script>

<template>
  <div class="max-w-md space-y-5">
    <p class="text-xs font-medium text-foreground">{{ t('settings.styleSection') }}</p>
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
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.preset') }}</p>
      <div class="flex gap-2">
        <button
          v-for="preset in presetCards"
          :key="preset.value"
          class="flex w-24 cursor-pointer flex-col gap-1 rounded-md border p-1"
          :class="
            surface === preset.value
              ? 'border-primary'
              : 'border-border hover:border-muted-foreground/40'
          "
          :title="preset.label"
          @click="setSurface(preset.value)"
        >
          <span class="block h-14 overflow-hidden rounded" :class="preset.surface">
            <span :class="preset.band" class="block h-2" />
            <span class="flex gap-1 p-1">
              <span class="block h-8 w-3 rounded bg-white" :class="preset.card" />
              <span class="flex flex-1 flex-col gap-1">
                <span :class="preset.band" class="block h-1.5 rounded" />
                <span class="mt-1 block h-3 w-2/3 rounded bg-white" :class="preset.card" />
              </span>
            </span>
          </span>
          <span
            class="text-center text-3xs"
            :class="surface === preset.value ? 'font-medium text-foreground' : 'text-muted-foreground'"
          >
            {{ preset.label }}
          </span>
        </button>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.chromeTone') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider v-model="tonePick" :min="-100" :max="100" :step="5" class="w-40" />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ tonePick > 0 ? `+${tonePick}` : tonePick }}
        </span>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.shadowStrength') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider v-model="shadowPick" :min="0" :max="100" :step="5" class="w-40" />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ shadowPick }}%
        </span>
      </div>
    </div>
    <p class="border-t border-border pt-4 text-xs font-medium text-foreground">
      {{ t('settings.typographySection') }}
    </p>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.scale') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider
          v-model="scalePick"
          :min="scaleRange.min"
          :max="scaleRange.max"
          :step="scaleRange.step"
          class="w-40"
        />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">{{ scale }}%</span>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontMono') }}</p>
      <UiSelect v-model="monoPick" :options="monoOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontSans') }}</p>
      <UiSelect v-model="sansPick" :options="sansOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.dataFontSize') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider
          v-model="fontPick"
          :min="fontSteps[0]"
          :max="fontSteps[fontSteps.length - 1]"
          class="w-40"
        />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ fontPrefs.dataFontSize }}px
        </span>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4 border-t border-border pt-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.language') }}</p>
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
