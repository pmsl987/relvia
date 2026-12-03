<script setup lang="ts">
/**
 * Appearance settings in two groups: style (the modern/retro style
 * cards over the default palette — under a pack they stand down; one
 * theme menu for light/dark/system and the named packs) and
 * typography (scale, fonts, data size); language sits between the
 * groups. Writes through the appearance composables; reads no props —
 * the settings shell owns layout, this owns the form.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import { setLocale } from '@/lib/i18n'
import {
  fontAvailable,
  useUiScale,
  useFontPrefs,
  useSurfacePreset,
  useThemePack,
  setThemeChoice,
  themeChoice,
  type SurfacePreset,
  type ThemeChoice,
  type UiScale,
} from '@/lib/theme'

const { t, locale } = useI18n()
const { scale, scaleRange, setScale } = useUiScale()
const { fontPrefs, fontSteps, setFontPrefs } = useFontPrefs()
const { surface, setSurface } = useSurfacePreset()
const { pack } = useThemePack()

// Scale is a pick, not a drag: a menu commits once per choice, so the
// form never zooms under the pointer mid-adjust.
const scaleOptions = scaleRange.values.map((value: number) => ({
  value: String(value),
  label: `${value}%`,
}))
const scalePick = computed({
  get: () => String(scale.value),
  set: (value: string) => setScale(value as UiScale),
})
const fontPick = computed({
  get: () => fontPrefs.value.dataFontSize,
  set: (value: number) => setFontPrefs({ dataFontSize: value }),
})

// Offered typefaces are filtered by what the machine really has; a picked
// typeface that later disappears degrades to the fallback in the stack.
// The first entry is the default (value '' — no override), named by
// the typeface the stack actually resolves to on this machine.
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

/** One theme menu — the IDEA model: the light/dark/system picks and
 *  the named packs are one flat list of looks, driven by the shared
 *  choice API (the menubar submenu switches through the same door).
 *  The surface style (modern/retro cards above) is a separate axis
 *  over the default palette only. */
// Locale-reactive: the labels rebuild when the language flips (a
// plain array would keep the first language's words).
const themeOptions = computed<{ value: ThemeChoice; label: string }[]>(() => [
  { value: 'system', label: t('settings.themeSystem') },
  { value: 'light', label: t('settings.themeLight') },
  { value: 'dark', label: t('settings.themeDark') },
  { value: 'monokai', label: 'Monokai' },
  { value: 'oneDark', label: 'One Dark' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'solarizedLight', label: t('settings.packSolarizedLight') },
  { value: 'solarizedDark', label: t('settings.packSolarizedDark') },
])
const themePick = computed<ThemeChoice>({
  get: () => themeChoice.value,
  set: (choice) => setThemeChoice(choice),
})

/** Preset cards are this section's only previewed group — the
 * difference between presets is surface separation, which only a
 * miniature reads at a glance. Fixed zinc palette classes, so the
 * preview never follows the live theme. The presets shape the
 * default palette only: under a pack the cards disable — a pack
 * ships its official colors, and the pick resumes when it is off. */
interface PresetCard {
  value: SurfacePreset
  label: string
  surface: string
  card: string
  cardBg: string
  band: string
}

const presetCards = computed<PresetCard[]>(() => [
  {
    value: 'modern',
    label: t('settings.presetModern'),
    surface: 'bg-zinc-100',
    card: '',
    cardBg: 'bg-zinc-50',
    band: 'bg-zinc-200',
  },
  {
    value: 'retro',
    label: t('settings.presetRetro'),
    surface: 'bg-zinc-200',
    card: 'border border-zinc-500 shadow-1',
    cardBg: 'bg-white',
    band: 'bg-zinc-500',
  },
])
</script>

<template>
  <div class="max-w-md space-y-5">
    <p class="text-xs font-medium text-foreground">{{ t('settings.styleSection') }}</p>
    <div>
      <p class="mb-1.5 text-xs text-muted-foreground">{{ t('settings.preset') }}</p>
      <div class="flex gap-2">
        <button
          v-for="preset in presetCards"
          :key="preset.value"
          :disabled="pack !== 'default'"
          class="flex w-24 flex-col gap-1 rounded-md border p-1 enabled:cursor-pointer disabled:pointer-events-none disabled:opacity-50"
          :class="
            surface === preset.value
              ? 'border-primary'
              : 'border-border hover:border-muted-foreground/40'
          "
          :title="pack !== 'default' ? t('settings.presetPackOnly') : preset.label"
          @click="setSurface(preset.value)"
        >
          <span class="block h-14 overflow-hidden rounded" :class="preset.surface">
            <span :class="preset.band" class="block h-2" />
            <span class="flex gap-1 p-1">
              <span class="block h-8 w-3 rounded" :class="[preset.cardBg, preset.card]" />
              <span class="flex flex-1 flex-col gap-1">
                <span :class="preset.band" class="block h-1.5 rounded" />
                <span class="mt-1 block h-3 w-2/3 rounded" :class="[preset.cardBg, preset.card]" />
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
      <p class="text-xs text-muted-foreground">{{ t('settings.theme') }}</p>
      <UiSelect v-model="themePick" :options="themeOptions" compact class="w-44" />
    </div>
    <!-- language shares the border the typography heading owns — the
         row reads as style's last, the line still splits the groups -->
    <div class="flex items-center justify-between gap-4">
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
    <p class="border-t border-border pt-4 text-xs font-medium text-foreground">
      {{ t('settings.typographySection') }}
    </p>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.scale') }}</p>
      <UiSelect v-model="scalePick" :options="scaleOptions" compact class="w-44" />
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
  </div>
</template>
